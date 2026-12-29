import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createProviderAuthService } from "../src/auth/store.js";
import { accountIdentity, createRuntimeAccountStore, newRuntimeAccount } from "../src/oauth/accounts.js";

const primary = "Fleet AI Gateway with Codex";

it("retires legacy subscriptions and their selection atomically without adopting a rollback sign-in", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-accounts-"));
  try {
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
    const open = () => createRuntimeAccountStore(createProviderAuthService({ authPath: path.join(dataDir, "auth.json") }));
    const accounts = open();
    const [codex, claude] = await Promise.all([accounts.list("codex"), accounts.list("claude")]);
    expect(claude.rows).toHaveLength(0);
    expect(codex.rows).toEqual([]);
    expect(codex.selectedId).toBeNull();
    expect(await open().list("codex")).toEqual(codex);
    const stored = fs.readFileSync(file, "utf8");
    expect(stored).not.toMatch(/secret-|refresh|team-|retired|ABCD|EFGH|person@example/);
    expect(stored).toContain("keep-this-key");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(stored), [primary]: { key: "rollback-secret", type: "oauth", refreshToken: "rollback-refresh" } }));
    const restarted = open();
    expect(fs.readFileSync(file, "utf8")).toBe(stored);
    expect(await restarted.list("codex")).toEqual(codex);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

it.each(["retired", "active"])("cleans a mixed v2 Codex roster once with the %s account selected", async (selection) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-accounts-"));
  try {
    const retired = { ...newRuntimeAccount(false), email: "old@example.test", identity: accountIdentity("old"), needsLogin: true };
    const active = { ...newRuntimeAccount(false), email: "active@example.test", identity: accountIdentity("active"), needsLogin: false };
    const selectedId = selection === "active" ? active.id : retired.id;
    const before = { revision: 3, rows: [retired, active], selectedId };
    const claude = { revision: 2, rows: [retired], selectedId: retired.id };
    const file = path.join(dataDir, "auth.json");
    fs.writeFileSync(file, JSON.stringify({
      [`${primary}:accounts`]: { key: "", type: "cli-accounts", version: 2, ...before },
      "Claude CLI:accounts": { key: "", type: "cli-accounts", version: 2, ...claude },
    }));
    const open = () => createRuntimeAccountStore(createProviderAuthService({ authPath: path.join(dataDir, "auth.json") }));
    const accounts = open();
    const clean = await accounts.list("codex");
    expect(clean.rows).toEqual([active]);
    expect(clean.selectedId).toBe(selection === "active" ? active.id : null);
    expect(await accounts.list("claude")).toEqual(claude);
    await expect(accounts.save("codex", before, before.rows, selectedId)).rejects.toThrow("account_conflict");
    expect(await open().list("codex")).toEqual(clean);

    // Expiry after the conversion is a reauthentication, not another migration.
    const expired = { ...active, needsLogin: true };
    await accounts.save("codex", clean, [expired], active.id);
    expect(await open().list("codex")).toMatchObject({ rows: [expired], selectedId: active.id });
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});
