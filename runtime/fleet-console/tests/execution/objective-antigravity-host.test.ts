import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createObjectiveAntigravityHost, createObjectiveAntigravityStaging } from "../../core/host/bootstrap/objective-antigravity.js";

it.skipIf(process.platform !== "darwin" || process.arch !== "arm64")("admits only the staged directory identity for the opening that owns it", async () => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "fleet-agy-staging-")));
  try {
    const parent = path.join(directory, "staging");
    const root = path.join(parent, "staged");
    const alias = path.join(parent, "alias");
    await mkdir(root, { mode: 0o700, recursive: true });
    await symlink(root, alias);
    const staging = createObjectiveAntigravityStaging(parent);
    const first = new AbortController();
    const other = new AbortController();
    expect(() => staging.admitRoots(first.signal, [parent])).toThrow();
    expect(() => staging.admitRoots(first.signal, [directory])).toThrow();
    expect(() => staging.admitRoots(first.signal, [alias])).toThrow();
    const revoke = staging.admitRoots(first.signal, [root]);
    expect(staging.isStagedRoot(root, first.signal)).toBe(true);
    expect(staging.isStagedRoot(root, other.signal)).toBe(false);
    expect(staging.isStagedRoot(alias, first.signal)).toBe(false);
    await rename(root, path.join(parent, "previous"));
    await mkdir(root, { mode: 0o700 });
    expect(staging.isStagedRoot(root, first.signal)).toBe(false);
    const revokeOther = staging.admitRoots(other.signal, [root]);
    other.abort();
    expect(staging.isStagedRoot(root, other.signal)).toBe(false);
    revokeOther();
    revoke();
  } finally { await rm(directory, { force: true, recursive: true }); }
});

it.skipIf(process.platform !== "darwin" || process.arch !== "arm64")("does not start an unverified Antigravity executable, even after explicit confirmation", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fleet-agy-attestation-"));
  try {
    const executable = path.join(directory, "agy");
    const home = path.join(directory, "home");
    const consoleDataDir = path.join(directory, "console");
    await Promise.all([mkdir(home, { mode: 0o700 }), mkdir(consoleDataDir, { mode: 0o700 }), writeFile(executable, "not the verified release", { mode: 0o700 })]);
    const spawnOwned = vi.fn(() => { throw new Error("must not spawn"); });
    const host = createObjectiveAntigravityHost({ processes: { spawnOwned }, consoleDataDir, env: { HOME: home, FLEET_ANTIGRAVITY_EXECUTABLE: executable } });
    expect(host).toBeDefined();
    expect(host?.readModels()).toBeUndefined();
    expect(spawnOwned).not.toHaveBeenCalled();
    await expect(host?.discoverModels(new AbortController().signal)).rejects.toMatchObject({ code: "policy-unavailable" });
    expect(host?.readModels()).toBeUndefined();
    expect(spawnOwned).not.toHaveBeenCalled();
    await host?.close();
  } finally { await rm(directory, { force: true, recursive: true }); }
});
