import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createMcpVault } from "../features/commodore/host/mcp-vault.js";

// Exercise the POSIX file boundary on macOS too. No test may open the developer's Keychain.
vi.mock("node:process", () => ({ platform: process.platform === "darwin" ? "linux" : process.platform }));
vi.mock("node:child_process", async importOriginal => process.platform === "win32"
  ? importOriginal<typeof import("node:child_process")>()
  : { execFile: () => { throw new Error("unexpected system credential access"); } });

let root: string;
let dir: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-mcp-security-"));
  dir = path.join(root, "plugins", "mcp-vault");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function records(): string[] {
  return fs.readdirSync(dir).filter(name => name.endsWith(".sealed")).map(name => path.join(dir, name));
}

it("recovers only the latest token, bound to its connection even if records are swapped", async () => {
  const vault = createMcpVault(root);
  const id = "../../service";
  const value = "synthetic refresh token 🔑";
  await Promise.all([vault.write(id, "old"), vault.write(id, value), vault.write("other", "another token")]);
  const reopened = createMcpVault(root);
  expect(await reopened.read(id)).toBe(value);
  expect(await reopened.read("other")).toBe("another token");
  for (const file of fs.readdirSync(dir)) {
    expect(fs.readFileSync(path.join(dir, file)).includes(value)).toBe(false);
  }
  const [a, b] = records();
  const saved = fs.readFileSync(a!);
  fs.writeFileSync(a!, fs.readFileSync(b!));
  fs.writeFileSync(b!, saved);
  await expect(reopened.read(id)).rejects.toMatchObject({ code: "mcp_vault_corrupt" });
  await reopened.remove(id);
  await reopened.remove(id);
  expect(await reopened.read(id)).toBeNull();
  expect(records()).toHaveLength(1);
});

it("refuses to replace an inaccessible key or ciphertext and recovers when access returns", async () => {
  const vault = createMcpVault(root);
  await vault.write("service", "original");
  const key = path.join(dir, "key");
  const file = records()[0]!;
  const saved = fs.readFileSync(file);
  const unavailable = { code: "mcp_vault_unavailable", message: "mcp_vault_unavailable" };
  if (process.platform !== "win32") {
    expect(fs.statSync(key).mode & 0o777).toBe(0o600);
    fs.chmodSync(key, 0o644);
    await expect(vault.read("service")).rejects.toMatchObject(unavailable);
    fs.chmodSync(key, 0o600);
  }
  fs.renameSync(key, key + ".offline");
  await expect(vault.read("service")).rejects.toMatchObject(unavailable);
  await expect(vault.write("another", "replacement")).rejects.toMatchObject(unavailable);
  expect(fs.existsSync(key)).toBe(false);
  expect(fs.readFileSync(file)).toEqual(saved);
  fs.renameSync(key + ".offline", key);
  expect(await vault.read("service")).toBe("original");
});
