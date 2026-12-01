import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, type BigIntStats } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createAntigravityRuntime, parseAntigravityModelSnapshot, verifyAgyHome, type AntigravityModelSnapshot } from "@fleet-console/agent-runtime/antigravity";
import { RuntimeError } from "@fleet-console/agent-runtime/canonical";
import { writeAtomicSync } from "@fleet-console/infra/fs-store";
import type { OwnedProcessPort } from "@fleet-console/process";

// Exact Google-signed darwin/arm64 release verified by the official 1.5.20 installer and Fleet's ACP measurements.
// Not a minimum version or a trust decision about another release/platform with the same version string.
const RELEASE = { version: "1.5.20", sha256: "5928eb6cde4b8d0bdf40808e5b9ced4769ed1ca3ca9d95e2344678ef0bebbf14" };
const notVerified = () => new RuntimeError("policy-unavailable", "A verified Antigravity CLI installation is required on the Console host.");
const absolute = (value: string): boolean => path.isAbsolute(value) && !value.includes("\0");
const stamp = (info: BigIntStats): string => [info.dev, info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join(":");
const identity = (info: BigIntStats): string | undefined => info.isFile() && !(info.mode & 0o022n) ? stamp(info) : undefined;
const snapshotFailure = () => new RuntimeError("policy-unavailable", "The Console could not safely update the Antigravity model snapshot.");
const snapshotLimit = 160 * 1024;

type Installation = { readonly path: string; readonly identity: string };
type ModelRecord = { readonly schema: 1; readonly installation: Installation; readonly snapshot: AntigravityModelSnapshot };

function modelSnapshotFile(consoleDir: string, home: string | undefined): () => string {
  // Pin the host slot without reading or creating a snapshot on construction.
  let expected: { root: string; stamp: string } | undefined;
  return () => {
    const { root } = verifyAgyHome(consoleDir, home);
    const info = lstatSync(root, { bigint: true });
    if (!info.isDirectory() || info.uid !== BigInt(process.getuid!()) || (info.mode & 0o022n) !== 0n) throw snapshotFailure();
    const stamp = `${info.dev}:${info.ino}:${info.uid}:${info.mode}`;
    if (expected && (expected.root !== root || expected.stamp !== stamp)) throw snapshotFailure();
    expected ??= { root, stamp };
    return path.join(root, "antigravity-models.json");
  };
}

function snapshotIdentity(info: BigIntStats): string | undefined {
  if (!info.isFile() || info.uid !== BigInt(process.getuid!()) || (info.mode & 0o077n) !== 0n || info.nlink !== 1n
    || info.size === 0n || info.size > BigInt(snapshotLimit)) return;
  return stamp(info);
}

function readModelRecord(file: string): { readonly record: ModelRecord; readonly identity: string } | undefined {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = fstatSync(fd, { bigint: true });
      const identity = snapshotIdentity(before);
      if (!identity) return;
      const bytes = Buffer.alloc(Number(before.size) + 1);
      let length = 0;
      while (length < bytes.length) {
        const received = readSync(fd, bytes, length, bytes.length - length, null);
        if (!received) break;
        length += received;
      }
      if (length !== Number(before.size) || snapshotIdentity(fstatSync(fd, { bigint: true })) !== identity
        || snapshotIdentity(lstatSync(file, { bigint: true })) !== identity) return;
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
      if (!parsed || typeof parsed !== "object" || Object.keys(parsed).length !== 3 || parsed.schema !== 1) return;
      const installation = parsed.installation;
      if (!installation || typeof installation !== "object" || Object.keys(installation).length !== 2
        || typeof installation.path !== "string" || installation.path.length > 4096 || !absolute(installation.path)
        || typeof installation.identity !== "string" || !/^-?\d{1,24}(?::-?\d{1,24}){5}$/.test(installation.identity)) return;
      const snapshot = parseAntigravityModelSnapshot(parsed.snapshot);
      if (snapshot) return { record: { schema: 1, installation: { path: installation.path, identity: installation.identity }, snapshot }, identity };
    } finally { closeSync(fd); }
  } catch { /* Absent, corrupt, linked, oversized or unsafe files are not a model snapshot. */ }
}

async function resolveExecutable(override: string | undefined, search: string | undefined): Promise<string> {
  const candidates = override === undefined ? (search ?? "").split(path.delimiter).filter(absolute).map(dir => path.join(dir, "agy"))
    : absolute(override) ? [override] : [];
  for (const candidate of candidates) {
    try {
      const resolved = await realpath(candidate);
      if (!(await stat(resolved)).isFile()) continue;
      await access(resolved, constants.X_OK);
      return resolved;
    } catch { /* Missing candidates do not become an executable. */ }
  }
  throw notVerified();
}

/** Hash an opened file rather than a path that could be replaced while the digest is read. No CLI call. */
async function attest(executable: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const handle = await open(executable, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat({ bigint: true });
    const before = identity(info);
    if (!before || info.size === 0n || info.size > 512n * 1024n * 1024n) throw notVerified();
    const hash = createHash("sha256");
    const stream = handle.createReadStream({ autoClose: false, signal, start: 0, end: Number(info.size) - 1 });
    for await (const chunk of stream) hash.update(chunk);
    signal.throwIfAborted();
    if (hash.digest("hex") !== RELEASE.sha256 || identity(await handle.stat({ bigint: true })) !== before
      || identity(lstatSync(executable, { bigint: true })) !== before) throw notVerified();
    return before;
  } finally { await handle.close(); }
}

/** Keep the staging exception bound to the exact connection and the directories it just produced. */
export function createObjectiveAntigravityStaging(stagingParent: string) {
  const openings = new WeakMap<AbortSignal, ReadonlyMap<string, string>>();
  const privateDirectory = (directory: string): string | undefined => {
    const info = lstatSync(directory, { bigint: true, throwIfNoEntry: false });
    const uid = process.getuid?.();
    return info?.isDirectory() && (info.mode & 0o077n) === 0n && uid !== undefined && info.uid === BigInt(uid)
      ? `${info.dev}:${info.ino}` : undefined;
  };
  return {
    stagingParent,
    admitRoots(signal: AbortSignal, roots: readonly string[]): () => void {
      signal.throwIfAborted();
      if (openings.has(signal) || !privateDirectory(stagingParent)) {
        throw new RuntimeError("policy-unavailable", "Cannot admit staged Antigravity extensions for this opening.");
      }
      const parent = realpathSync(stagingParent);
      const grants = new Map<string, string>();
      for (const root of roots) {
        const rel = path.relative(parent, root);
        const identity = rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
          && realpathSync(root) === root && privateDirectory(root);
        if (!identity) throw new RuntimeError("policy-unavailable", "Cannot admit this staged Antigravity extension root.");
        grants.set(root, identity);
      }
      openings.set(signal, grants);
      return () => { if (openings.get(signal) === grants) openings.delete(signal); };
    },
    isStagedRoot(root: string, signal: AbortSignal): boolean {
      const identity = !signal.aborted && openings.get(signal)?.get(root);
      return !!identity && privateDirectory(root) === identity;
    },
  };
}

/** Objective-only host port. Startup and roster reads never hash, launch, or discover a CLI. */
export function createObjectiveAntigravityHost(input: {
  readonly processes: OwnedProcessPort;
  readonly consoleDataDir: string;
  readonly isManagedWorkspace?: (cwd: string) => boolean;
  readonly env: Readonly<NodeJS.ProcessEnv>;
}) {
  if (process.platform !== "darwin" || process.arch !== "arm64") return undefined;
  const env = { ...input.env };
  const executablePath = env.FLEET_ANTIGRAVITY_EXECUTABLE;
  let verified: Installation | undefined;
  let flight: Promise<void> | undefined;
  let active: AbortController | undefined;
  let closed = false;
  let restoreAllowed = true;
  const file = modelSnapshotFile(input.consoleDataDir, env.HOME);
  const staging = createObjectiveAntigravityStaging(path.join(input.consoleDataDir, "objective-antigravity-extensions"));
  const runtime = createAntigravityRuntime({
    ...input, env, ...(executablePath === undefined ? {} : { executablePath }), profile: "objective-project",
    isStagedRoot: (root, signal) => !closed && staging.isStagedRoot(root, signal),
    installedVersion(resolved) {
      if (closed || verified?.path !== resolved) return undefined;
      try { return identity(lstatSync(resolved, { bigint: true })) === verified.identity ? RELEASE.version : undefined; }
      catch { return undefined; }
    },
  });
  function suppressModels(): void {
    verified = undefined;
    runtime.invalidateModels();
  }

  function clearModels(): void {
    restoreAllowed = false;
    active?.abort();
    suppressModels();
    try { unlinkSync(file()); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw snapshotFailure(); }
  }

  async function duringConfirmation(signal: AbortSignal | undefined, action: (opening: AbortSignal) => Promise<void>): Promise<void> {
    if (flight) throw new RuntimeError("invalid-request", "Antigravity model confirmation is already running.");
    const controller = new AbortController();
    const opening = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    opening.throwIfAborted();
    active = controller;
    const current = Promise.resolve().then(() => action(opening));
    flight = current;
    try { await current; }
    catch (error) { suppressModels(); throw error; }
    finally { if (flight === current) { flight = undefined; active = undefined; } }
  }

  const readModels = () => flight ? undefined : runtime.readConfirmedModels();
  return {
    runtime: { ...runtime, readConfirmedModels: readModels, async listModels() { return readModels(); } },
    staging,
    readModels,
    clearModels,
    async restoreModels(signal?: AbortSignal): Promise<void> {
      if (closed || !restoreAllowed || flight || signal?.aborted || runtime.readConfirmedModels()) return;
      try {
        const loaded = readModelRecord(file());
        if (!loaded) return;
        await duringConfirmation(signal, async opening => {
          const candidate = await resolveExecutable(executablePath, env.PATH);
          const expected = loaded.record.installation;
          if (candidate !== expected.path || identity(lstatSync(candidate, { bigint: true })) !== expected.identity) return;
          // A private cache file is not authority to execute a binary. Repeat the pinned digest
          // check asynchronously before allowing either catalogue publication or live launch.
          if (await attest(candidate, opening) !== expected.identity) return;
          opening.throwIfAborted();
          if (snapshotIdentity(lstatSync(file(), { bigint: true })) !== loaded.identity) return;
          verified = expected;
          if (!runtime.restoreModelSnapshot(loaded.record.snapshot)) suppressModels();
        });
      } catch { /* An unverifiable snapshot stays unavailable until explicit confirmation. */ }
    },
    async discoverModels(signal: AbortSignal): Promise<void> {
      if (closed) throw notVerified();
      if (flight) throw new RuntimeError("invalid-request", "Antigravity model confirmation is already running.");
      signal.throwIfAborted();
      // A failed or cancelled refresh must not leave the previous account's models on disk.
      clearModels();
      await duringConfirmation(signal, async opening => {
        const candidate = await resolveExecutable(executablePath, env.PATH);
        const candidateIdentity = await attest(candidate, opening);
        opening.throwIfAborted();
        verified = { path: candidate, identity: candidateIdentity };
        await runtime.discoverModels(opening);
        opening.throwIfAborted();
        const snapshot = runtime.captureModelSnapshot();
        if (!snapshot) throw snapshotFailure();
        const serialized = JSON.stringify({ schema: 1, installation: verified, snapshot } satisfies ModelRecord);
        if (Buffer.byteLength(serialized) > snapshotLimit) throw snapshotFailure();
        // No async boundary between the cancellation check and replacement: clearModels cannot
        // race a pending write back onto disk. The writer publishes only a complete private file.
        try { writeAtomicSync(file(), serialized, { mode: 0o600 }); }
        catch { throw snapshotFailure(); }
      });
    },
    async close() {
      closed = true;
      active?.abort();
      suppressModels();
      await flight?.catch(() => undefined);
    },
  };
}
