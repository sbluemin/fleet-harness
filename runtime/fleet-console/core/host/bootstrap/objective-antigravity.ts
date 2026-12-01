import { createHash } from "node:crypto";
import { constants, lstatSync, realpathSync, type BigIntStats } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { createAntigravityRuntime } from "@fleet-console/agent-runtime/antigravity";
import { RuntimeError } from "@fleet-console/agent-runtime/canonical";
import type { OwnedProcessPort } from "@fleet-console/process";

// Exact Google-signed darwin/arm64 release verified by the official 1.5.20 installer and Fleet's ACP measurements.
// Not a minimum version or a trust decision about another release/platform with the same version string.
const RELEASE = { version: "1.5.20", sha256: "5928eb6cde4b8d0bdf40808e5b9ced4769ed1ca3ca9d95e2344678ef0bebbf14" };
const notVerified = () => new RuntimeError("policy-unavailable", "A verified Antigravity CLI installation is required on the Console host.");
const absolute = (value: string): boolean => path.isAbsolute(value) && !value.includes("\0");
const identity = (info: BigIntStats): string | undefined => info.isFile() && !(info.mode & 0o022n)
  ? [info.dev, info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join(":") : undefined;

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
  let verified: { path: string; identity: string } | undefined;
  let flight: Promise<unknown> | undefined;
  let closed = false;
  const lifetime = new AbortController();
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
  return {
    runtime,
    staging,
    readModels: runtime.readConfirmedModels,
    async discoverModels(signal: AbortSignal) {
      if (closed) throw notVerified();
      if (flight) throw new RuntimeError("invalid-request", "Antigravity model confirmation is already running.");
      verified = undefined;
      runtime.invalidateModels();
      const opening = AbortSignal.any([signal, lifetime.signal]);
      const current = (async () => {
        const candidate = await resolveExecutable(executablePath, env.PATH);
        const candidateIdentity = await attest(candidate, opening);
        opening.throwIfAborted();
        verified = { path: candidate, identity: candidateIdentity };
        return runtime.discoverModels(opening);
      })();
      flight = current;
      try { await current; }
      finally { if (flight === current) flight = undefined; }
    },
    async close() {
      closed = true;
      lifetime.abort();
      runtime.invalidateModels();
      await flight?.catch(() => undefined);
    },
  };
}
