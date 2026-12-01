import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import type { OwnedProcessPort } from "@fleet-console/process";
import { createObjectiveAntigravityHost, createObjectiveAntigravityStaging } from "../../core/host/bootstrap/objective-antigravity.js";

const fakeRelease = vi.hoisted(() => ({ bytes: "test-only Antigravity release bytes\n", attestations: 0 }));
vi.mock("node:crypto", async importOriginal => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const fakeDigest = actual.createHash("sha256").update(fakeRelease.bytes).digest("hex");
  return { ...actual, createHash: (...args: Parameters<typeof actual.createHash>) => {
    const hash = actual.createHash(...args);
    return new Proxy(hash, { get(target, field) {
      if (field === "digest") return (encoding?: "hex") => {
        const result = encoding ? target.digest(encoding) : target.digest();
        if (result !== fakeDigest) return result;
        fakeRelease.attestations++;
        return "5928eb6cde4b8d0bdf40808e5b9ced4769ed1ca3ca9d95e2344678ef0bebbf14";
      };
      const value = Reflect.get(target, field);
      return typeof value === "function" ? value.bind(target) : value;
    } });
  } };
});

const macArm = process.platform === "darwin" && process.arch === "arm64";
const abortable = () => new AbortController().signal;
const confirmed = [{ model: { runtime: "antigravity", id: "verified-test-model" }, label: "Verified test model" }];

function spawnFake(waitForNew?: Promise<void>, beforeNew?: () => void) {
  return vi.fn<OwnedProcessPort["spawnOwned"]>(() => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, pid: 1, exitCode: null, kill: () => false, killGroup: () => false });
    const input = createInterface({ input: stdin });
    input.on("line", async line => {
      const req = JSON.parse(line);
      let result: unknown;
      if (req.method === "initialize") result = { protocolVersion: 1, agentInfo: { version: "1.5.20" }, agentCapabilities: { sessionCapabilities: { close: {} } } };
      else if (req.method === "session/new") {
        beforeNew?.();
        if (waitForNew) await waitForNew;
        result = { sessionId: "nonpersistent-session-id", _meta: { token: "dummy-secret-to-omit" }, configOptions: [
          { id: "model", options: [{ value: "verified-test-model", name: "Verified test model" }] },
        ] };
      } else if (req.method === "session/close") result = {};
      else throw new Error(`Unexpected method: ${req.method}`);
      if (!stdout.writableEnded && !stdout.destroyed) stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result })}\n`);
    });
    input.once("close", () => { stdout.end(); stderr.end(); child.emit("exit", 0, null); });
    return child;
  });
}

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "fleet-agy-snapshots-")));
  const home = path.join(root, "home");
  const consoleDataDir = path.join(root, "slot");
  const executable = path.join(root, "agy-fixture");
  const file = path.join(consoleDataDir, "antigravity-models.json");
  await Promise.all([mkdir(home, { mode: 0o700 }), mkdir(consoleDataDir, { mode: 0o700 }), writeFile(executable, fakeRelease.bytes, { mode: 0o700 })]);
  const hosts: NonNullable<ReturnType<typeof createObjectiveAntigravityHost>>[] = [];
  return {
    root, file, consoleDataDir, executable,
    host(spawnOwned: OwnedProcessPort["spawnOwned"]) {
      const host = createObjectiveAntigravityHost({ processes: { spawnOwned }, consoleDataDir, env: { HOME: home, FLEET_ANTIGRAVITY_EXECUTABLE: executable } })!;
      hosts.push(host);
      return host;
    },
    async close() { await Promise.all(hosts.map(host => host.close())); await rm(root, { recursive: true, force: true }); },
  };
}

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

it.skipIf(!macArm)("restores verified, sanitized model data on a normal restart with no spawn", async () => {
  const data = await fixture();
  try {
    const spawn = spawnFake();
    const first = data.host(spawn);
    const before = fakeRelease.attestations;
    await first.discoverModels(abortable());
    expect(first.readModels()).toEqual(confirmed);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(fakeRelease.attestations).toBe(before + 1);
    const serialized = await readFile(data.file, "utf8");
    expect(serialized).not.toContain("nonpersistent-session-id");
    expect(serialized).not.toContain("dummy-secret-to-omit");
    expect((await stat(data.file)).mode & 0o777).toBe(0o600);
    await first.close();
    const mustNotSpawn = vi.fn(() => { throw new Error("restore must not launch any provider"); });
    const restarted = data.host(mustNotSpawn);
    expect(restarted.readModels()).toBeUndefined();
    expect(fakeRelease.attestations).toBe(before + 1);
    await restarted.restoreModels();
    expect(fakeRelease.attestations).toBe(before + 2); // disk data alone is not an installation attestation
    expect(restarted.readModels()).toEqual(confirmed);
    expect(await restarted.runtime.listModels?.()).toBe(restarted.readModels());
    expect(restarted.runtime.getAvailability()).toEqual({ available: true });
    expect(mustNotSpawn).not.toHaveBeenCalled();
  } finally { await data.close(); }
});

it.skipIf(!macArm)("does not trust corrupted, unsafe, or transplanted catalogue files or a replacement installation", async () => {
  const data = await fixture();
  try {
    const first = data.host(spawnFake());
    await first.discoverModels(abortable());
    await first.close();
    const pristine = await readFile(data.file, "utf8");
    const mustNotSpawn = vi.fn(() => { throw new Error("invalid snapshot must not start a provider"); });
    async function rejectRestore() {
      const restarted = data.host(mustNotSpawn);
      await restarted.restoreModels();
      expect(restarted.readModels()).toBeUndefined();
      expect(restarted.runtime.getAvailability()).toMatchObject({ available: false });
    }
    await writeFile(data.file, "{truncated");
    await rejectRestore();
    await writeFile(data.file, "x".repeat(160 * 1024 + 1));
    await rejectRestore();
    const malformed = JSON.parse(pristine);
    malformed.snapshot.models[0].unexpected = "not allowed metadata";
    await writeFile(data.file, JSON.stringify(malformed));
    await rejectRestore();
    await writeFile(data.file, pristine);
    await chmod(data.file, 0o644);
    await rejectRestore();
    await chmod(data.file, 0o600);
    const target = `${data.file}.outside`;
    await rename(data.file, target);
    await symlink(target, data.file);
    await rejectRestore();
    await rm(data.file);
    expect(await readFile(target, "utf8")).toBe(pristine);
    await rename(target, data.file);

    // Same bytes and path, new inode. The original attestation does not transfer.
    await rename(data.executable, `${data.executable}.previous`);
    await writeFile(data.executable, fakeRelease.bytes, { mode: 0o700 });
    await rejectRestore();
    await rm(data.executable);
    await rename(`${data.executable}.previous`, data.executable);

    // Use a newly confirmed record so this case cannot pass merely due to a file ctime change.
    const fresh = data.host(spawnFake());
    await fresh.discoverModels(abortable());
    await fresh.close();
    const isolated = await readFile(data.file, "utf8");
    await rename(data.consoleDataDir, `${data.consoleDataDir}.previous`);
    await mkdir(data.consoleDataDir, { mode: 0o700 });
    await writeFile(data.file, isolated, { mode: 0o600 });
    await rejectRestore();

    const home = path.join(data.root, "home");
    const personal = path.join(home, ".gemini");
    await mkdir(personal);
    const personalFile = path.join(personal, path.basename(data.file));
    await writeFile(personalFile, isolated, { mode: 0o600 });
    const misplaced = createObjectiveAntigravityHost({ processes: { spawnOwned: mustNotSpawn }, consoleDataDir: personal,
      env: { HOME: home, FLEET_ANTIGRAVITY_EXECUTABLE: data.executable } })!;
    await misplaced.restoreModels();
    expect(misplaced.readModels()).toBeUndefined();
    expect(() => misplaced.clearModels()).toThrow();
    expect(await readFile(personalFile, "utf8")).toBe(isolated);
    await misplaced.close();
    expect(mustNotSpawn).not.toHaveBeenCalled();
  } finally { await data.close(); }
});

it.skipIf(!macArm)("clearing models cancels restore and discovery without republishing the prior snapshot", async () => {
  const data = await fixture();
  let reply!: () => void;
  const waiting = new Promise<void>(resolve => { reply = resolve; });
  let newEntered = false;
  try {
    const first = data.host(spawnFake());
    await first.discoverModels(abortable());
    await first.close();
    const stale = await readFile(data.file, "utf8");
    const mustNotSpawn = vi.fn(() => { throw new Error("restore must not launch a provider"); });
    const restoring = data.host(mustNotSpawn);
    const restoringFlight = restoring.restoreModels();
    restoring.clearModels();
    expect(restoring.readModels()).toBeUndefined();
    expect(existsSync(data.file)).toBe(false);
    await restoringFlight;
    expect(await restoring.runtime.listModels?.()).toBeUndefined();
    expect(restoring.runtime.getAvailability()).toMatchObject({ available: false });
    expect(mustNotSpawn).not.toHaveBeenCalled();
    // Even if old bytes appear again, Off suppresses all implicit restores in this host.
    await writeFile(data.file, stale, { mode: 0o600 });
    await restoring.restoreModels();
    expect(restoring.readModels()).toBeUndefined();
    restoring.clearModels();

    const spawn = spawnFake(waiting, () => { newEntered = true; });
    const discovering = data.host(spawn);
    const flight = discovering.discoverModels(abortable());
    const rejected = expect(flight).rejects.toBeDefined();
    await vi.waitFor(() => expect(newEntered).toBe(true));
    expect(spawn).toHaveBeenCalledTimes(1);
    discovering.clearModels();
    expect(discovering.readModels()).toBeUndefined();
    reply(); // A provider reply that arrives after Off cannot reinstate the retired roster.
    await rejected;
    expect(existsSync(data.file)).toBe(false);
    expect(await discovering.runtime.listModels?.()).toBeUndefined();
    expect(discovering.runtime.getAvailability()).toMatchObject({ available: false });
  } finally { await data.close(); }
});
