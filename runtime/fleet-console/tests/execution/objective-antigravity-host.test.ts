import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createObjectiveAntigravityHost } from "../../core/host/bootstrap/objective-antigravity.js";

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
