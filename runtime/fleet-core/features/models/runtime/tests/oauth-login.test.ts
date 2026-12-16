import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createProviderAuthService } from "../src/auth/store.js";
import { accountIdentity, createRuntimeAccountStore } from "../src/oauth/accounts.js";

it("retires legacy subscriptions atomically, retaining API keys, display order and explicit selection across restarts", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-accounts-"));
  try {
    const primary = "Fleet AI Gateway with Codex";
    const file = path.join(dataDir, "auth.json");
    fs.writeFileSync(file, JSON.stringify({
      "Anthropic API": { key: "keep-this-key" },
      [primary]: { type: "oauth", key: "secret-a", refreshToken: "refresh-a", accountId: "team-a" },
      [`${primary}:accounts`]: {
        key: "", type: "codex-accounts", version: 1, selectedId: "other", order: ["other"],
        primary: { accountId: "team-a", shortTag: "ABCD", refreshTokenHash: "retired" },
        accounts: { other: { key: "secret-b", refreshToken: "refresh-b", accountId: "team-b", shortTag: "EFGH", display: { email: "person@example.test" } } },
      },
    }));
    const open = () => createRuntimeAccountStore(createProviderAuthService({ dataDir }));
    const accounts = open();
    const [codex, claude] = await Promise.all([accounts.list("codex"), accounts.list("claude")]);
    expect(claude.rows).toHaveLength(0);
    expect(codex.rows).toMatchObject([
      { primary: true, shortTag: "ABCD", needsLogin: true, identity: accountIdentity("team-a") },
      { primary: false, shortTag: "EFGH", needsLogin: true, email: "person@example.test", identity: accountIdentity("team-b") },
    ]);
    expect(codex.selectedId).toBe(codex.rows[1]?.id);
    expect(await open().list("codex")).toEqual(codex);
    const stored = fs.readFileSync(file, "utf8");
    expect(stored).not.toMatch(/secret-|refresh|team-|retired/);
    expect(stored).toContain("keep-this-key");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(stored), [primary]: { key: "rollback-secret", type: "oauth", refreshToken: "rollback-refresh" } }));
    const restarted = open();
    expect(fs.readFileSync(file, "utf8")).toBe(stored);
    expect(await restarted.list("codex")).toEqual(codex);
    await accounts.save("codex", codex, codex.rows, null);
    await expect(accounts.save("codex", codex, codex.rows, codex.selectedId)).rejects.toThrow("account_conflict");
    expect((await open().list("codex")).selectedId).toBeNull();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});
