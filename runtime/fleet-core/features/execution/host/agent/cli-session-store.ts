import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs, realpathSync } from "node:fs";
import path from "node:path";

import type { RuntimeId } from "@fleet-console/agent-runtime/canonical";
import { claudeProjectKey } from "@fleet-console/agent-runtime/claude";

export type CliSessionProvider = "claude" | "anthropic" | "codex" | "antigravity";
export type CliSessionRole = "commander" | "swarm-commander" | "member";

export interface PersistedCliSession {
  readonly runtime: RuntimeId;
  readonly provider: CliSessionProvider;
  readonly accountKey: string;
  readonly home: string;
  readonly cwd: string;
  readonly role: CliSessionRole;
  readonly sessionId: string;
  readonly storagePath?: string;
  readonly model: string;
  readonly effort?: string | null;
  readonly instructionsHash: string;
  readonly lastActiveAt: number;
  readonly lastBoardUpdatedAt?: number;
  readonly lastContextTokens?: number;
  readonly turns: number;
}

export interface OwnedCliSessionArtifact {
  readonly runtime: RuntimeId;
  readonly home: string;
  readonly cwd: string;
  readonly sessionId: string;
  readonly storagePath?: string;
}

export interface ObjectiveCliSessionState {
  readonly version: 1;
  readonly current: PersistedCliSession | null;
  readonly owned: readonly OwnedCliSessionArtifact[];
}

export interface CliResumePolicy {
  /** Prompt-cache warm window (ms). Within this window, larger contexts still beat a cold restart. */
  readonly warmIdleMs: number;
  /** Maximum idle age (ms) for resuming any conversation. Beyond this, start fresh from the board. */
  readonly coldMaxIdleMs: number;
  /** Maximum last context occupancy (tokens) allowed while the cache is likely warm. */
  readonly warmMaxContextTokens: number;
  /** Optional per-runtime override for `warmMaxContextTokens`. */
  readonly warmMaxContextTokensByRuntime?: Readonly<Partial<Record<RuntimeId, number>>>;
  /** Maximum fraction of the target model's context window allowed while warm. */
  readonly warmMaxWindowRatio: number;
  /** Maximum last context occupancy (tokens) allowed once the prompt cache has cooled. */
  readonly coldMaxContextTokens: number;
  /** Maximum fraction of the target model's context window allowed once cooled. */
  readonly coldMaxWindowRatio: number;
  /** Fallback turn cap when lastContextTokens was not observed and the cache has cooled. */
  readonly coldMaxTurns: number;
}

/**
 * Default cache-cost resume limits, grounded in f44d108a benchmark telemetry:
 * - Fresh Commander open + re-orientation costs ~39k-72k cacheCreate + ~122k-276k cacheRead + 41-62s on Claude
 *   (~100k-160k input-eq), ~25k-30k newInput + ~250k-400k cacheRead + 20-45s on Codex, and ~68k-114k newInput +
 *   30-60s on agy; typical Commander sessions average ~88k context on Claude C (49k-94k on A/B/D).
 * - Warm cache (<= 5 min universal TTL): cache-read discount (~0.1x) beats fresh start up to 200k tokens (<= 80% window)
 *   on Codex and Antigravity. On Claude, two paired C W3 runs at ~189k and ~196k cost less when opened fresh, so the
 *   cap is set lower, at 140k.
 * - Cold cache (5 min .. 2 hr): uncached re-read (~1.0-1.25x once) still beats fresh re-orientation + latency up to
 *   120k tokens (<= 50% window, or <= 25 turns if context occupancy was unobserved); above that, open fresh.
 * - Stale (> 2 hr): always open fresh; the board is long-term memory.
 */
export const DEFAULT_CLI_RESUME_POLICY: CliResumePolicy = Object.freeze({
  warmIdleMs: 5 * 60_000,
  coldMaxIdleMs: 2 * 60 * 60_000,
  warmMaxContextTokens: 200_000,
  warmMaxContextTokensByRuntime: Object.freeze({
    claude: 140_000,
  }),
  warmMaxWindowRatio: 0.8,
  coldMaxContextTokens: 120_000,
  coldMaxWindowRatio: 0.5,
  coldMaxTurns: 25,
});

export interface ResumeCandidateRequest {
  readonly runtime: RuntimeId;
  readonly provider: CliSessionProvider;
  readonly accountKey: string;
  readonly home: string;
  readonly cwd: string;
  readonly role: CliSessionRole;
  readonly model: string;
  readonly instructionsHash: string;
  readonly targetContextWindow?: number;
  readonly now: number;
}

export type ResumeEvaluation =
  | { readonly eligible: true; readonly session: PersistedCliSession; readonly tier: "warm" | "cold" }
  | {
    readonly eligible: false;
    readonly reason:
      | "none"
      | "invalid_id"
      | "runtime_mismatch"
      | "provider_mismatch"
      | "account_mismatch"
      | "home_mismatch"
      | "cwd_mismatch"
      | "role_mismatch"
      | "context_exceeds_window"
      | "stale"
      | "warm_context_too_large"
      | "cold_context_too_large"
      | "cold_too_many_turns";
  };

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_OWNED_ARTIFACTS = 64;
const PREFLIGHT_TAIL_BYTES = 64 * 1024;

export function hashInstructions(text: string | undefined): string {
  return createHash("sha256").update(text ?? "").digest("hex").slice(0, 16);
}

/**
 * Strict verified account identity check. Never treats an unverified or placeholder key
 * (empty, `:default`, `:unknown`) as matching any account: both stored and current keys
 * must be concrete verified identities and strictly equal.
 */
export function isVerifiedAccountKey(key: string): boolean {
  return key.length > 0 && !key.endsWith(":default") && !key.endsWith(":unknown");
}

export function sameAccountKey(stored: string, current: string): boolean {
  return isVerifiedAccountKey(stored) && isVerifiedAccountKey(current) && stored === current;
}

export function evaluateResumeCandidate(
  current: PersistedCliSession | null | undefined,
  request: ResumeCandidateRequest,
  policy: CliResumePolicy = DEFAULT_CLI_RESUME_POLICY,
): ResumeEvaluation {
  if (!current) return { eligible: false, reason: "none" };
  if (!UUID_RE.test(current.sessionId)) return { eligible: false, reason: "invalid_id" };
  if (current.runtime !== request.runtime) return { eligible: false, reason: "runtime_mismatch" };
  if (current.provider !== request.provider) return { eligible: false, reason: "provider_mismatch" };
  if (!sameAccountKey(current.accountKey, request.accountKey)) return { eligible: false, reason: "account_mismatch" };
  if (current.home !== request.home) return { eligible: false, reason: "home_mismatch" };
  if (current.cwd !== request.cwd) return { eligible: false, reason: "cwd_mismatch" };
  if (current.role !== request.role) return { eligible: false, reason: "role_mismatch" };

  const targetWindow = typeof request.targetContextWindow === "number"
    && Number.isFinite(request.targetContextWindow) && request.targetContextWindow > 0
    ? request.targetContextWindow
    : undefined;
  const occupied = typeof current.lastContextTokens === "number"
    && Number.isFinite(current.lastContextTokens) && current.lastContextTokens >= 0
    ? current.lastContextTokens
    : undefined;
  if (occupied !== undefined && targetWindow !== undefined && occupied > targetWindow) {
    return { eligible: false, reason: "context_exceeds_window" };
  }

  const idleMs = Math.max(0, request.now - current.lastActiveAt);
  if (idleMs > policy.coldMaxIdleMs) return { eligible: false, reason: "stale" };

  // Prompt cache only hits when both the model and system instructions match the saved session;
  // if either changed, apply the cold cap even within the warm idle window.
  const cachePrefixMatches = current.model === request.model && current.instructionsHash === request.instructionsHash;
  if (idleMs <= policy.warmIdleMs && cachePrefixMatches) {
    const warmTokenCap = policy.warmMaxContextTokensByRuntime?.[request.runtime] ?? policy.warmMaxContextTokens;
    const cap = targetWindow !== undefined
      ? Math.min(warmTokenCap, Math.floor(targetWindow * policy.warmMaxWindowRatio))
      : warmTokenCap;
    if (occupied !== undefined && occupied > cap) return { eligible: false, reason: "warm_context_too_large" };
    return { eligible: true, session: current, tier: "warm" };
  }

  if (occupied !== undefined) {
    const cap = targetWindow !== undefined
      ? Math.min(policy.coldMaxContextTokens, Math.floor(targetWindow * policy.coldMaxWindowRatio))
      : policy.coldMaxContextTokens;
    if (occupied > cap) return { eligible: false, reason: "cold_context_too_large" };
    return { eligible: true, session: current, tier: "cold" };
  }
  if (current.turns > policy.coldMaxTurns) return { eligible: false, reason: "cold_too_many_turns" };
  return { eligible: true, session: current, tier: "cold" };
}

function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function resolveContained(root: string, candidate: string): Promise<string | null> {
  try {
    const realRoot = await fs.realpath(root);
    const realTarget = await fs.realpath(candidate);
    if (!isWithin(realRoot, realTarget)) return null;
    return realTarget;
  } catch {
    return null;
  }
}

async function isValidJsonlFile(file: string): Promise<boolean> {
  let handle: fs.FileHandle | undefined;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size <= 0) return false;
    handle = await fs.open(file, "r");
    const headLen = Math.min(stat.size, PREFLIGHT_TAIL_BYTES);
    const headBuf = Buffer.alloc(headLen);
    const headRead = await handle.read(headBuf, 0, headLen, 0);
    const headText = headBuf.subarray(0, headRead.bytesRead).toString("utf8");
    const firstLine = headText.split(/\r?\n/u).find((line) => line.trim().length > 0);
    if (!firstLine) return false;
    const firstParsed = JSON.parse(firstLine);
    if (!firstParsed || typeof firstParsed !== "object") return false;

    if (stat.size > PREFLIGHT_TAIL_BYTES) {
      const start = Math.max(0, stat.size - PREFLIGHT_TAIL_BYTES);
      const tailLen = stat.size - start;
      const tailBuf = Buffer.alloc(tailLen);
      const tailRead = await handle.read(tailBuf, 0, tailLen, start);
      const lines = tailBuf.subarray(0, tailRead.bytesRead).toString("utf8").split(/\r?\n/u).filter((line) => line.trim().length > 0);
      const lastLine = lines.at(-1);
      if (!lastLine) return false;
      const lastParsed = JSON.parse(lastLine);
      if (!lastParsed || typeof lastParsed !== "object") return false;
    } else {
      const lines = headText.split(/\r?\n/u).filter((line) => line.trim().length > 0);
      const lastLine = lines.at(-1);
      if (lastLine && lastLine !== firstLine) {
        const lastParsed = JSON.parse(lastLine);
        if (!lastParsed || typeof lastParsed !== "object") return false;
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export interface CliSessionStoreOptions {
  readonly consoleDataDir: string;
  readonly policy?: CliResumePolicy;
  readonly now?: () => number;
  /** Optional cap on retained historical owned artifacts per objective (default 64); evicted non-current artifacts are deleted from disk before dropping their references. */
  readonly maxOwnedArtifacts?: number;
  /** Optional best-effort Codex thread/delete hook invoked on permanent objective purge or artifact eviction. */
  readonly deleteCodexThread?: (args: { readonly codexHome: string; readonly threadId: string }) => Promise<boolean>;
}

export interface CliSessionStore {
  read(objectiveId: string): Promise<ObjectiveCliSessionState | null>;
  evaluate(objectiveId: string, request: Omit<ResumeCandidateRequest, "now">): Promise<ResumeEvaluation>;
  /** Fast pre-flight verification that the CLI's on-disk session record exists and is intact inside Fleet's agent-runtime root. */
  preflight(session: PersistedCliSession): Promise<boolean>;
  record(objectiveId: string, session: PersistedCliSession): Promise<void>;
  /** Record a CLI session artifact for permanent-deletion cleanup without marking it resumable yet. */
  trackOwned(objectiveId: string, artifact: OwnedCliSessionArtifact): Promise<void>;
  clearCurrent(objectiveId: string): Promise<void>;
  /** Permanently delete all CLI session records owned by this objective/member inside Fleet's isolated CLI homes. */
  purgeObjective(objectiveId: string): Promise<void>;
}

/**
 * Server-private durable store for Objective (Commander & Member) CLI session resumption and
 * permanent-deletion cleanup. Stored under `<consoleDataDir>/agent-runtime/chat-sessions/` so
 * provider session identities and raw filesystem paths never enter `ObjectiveRecord` or browser DTOs.
 */
export function createCliSessionStore(options: CliSessionStoreOptions): CliSessionStore {
  const policy = options.policy ?? DEFAULT_CLI_RESUME_POLICY;
  const now = options.now ?? Date.now;
  const maxOwned = typeof options.maxOwnedArtifacts === "number" && Number.isFinite(options.maxOwnedArtifacts) && options.maxOwnedArtifacts >= 1
    ? Math.floor(options.maxOwnedArtifacts)
    : MAX_OWNED_ARTIFACTS;
  const runtimeRoot = (): string => {
    try {
      return path.join(realpathSync.native(options.consoleDataDir), CONSOLE_DATA_DIRECTORIES.agentRuntime);
    } catch {
      return path.resolve(options.consoleDataDir, CONSOLE_DATA_DIRECTORIES.agentRuntime);
    }
  };
  const storeDir = (): string => path.join(runtimeRoot(), "chat-sessions");
  const recordPath = (objectiveId: string): string | null => {
    if (!SAFE_SEGMENT_RE.test(objectiveId)) return null;
    return path.join(storeDir(), `${objectiveId}.json`);
  };

  // Serialize writes and purges per objectiveId so concurrent updates never clobber each other.
  const chains = new Map<string, Promise<unknown>>();
  function ordered<T>(objectiveId: string, run: () => Promise<T>): Promise<T> {
    const prev = chains.get(objectiveId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(run);
    const tracked = next.finally(() => {
      if (chains.get(objectiveId) === tracked) chains.delete(objectiveId);
    });
    chains.set(objectiveId, tracked);
    return next;
  }

  async function readRaw(objectiveId: string): Promise<ObjectiveCliSessionState | null> {
    const file = recordPath(objectiveId);
    if (!file) return null;
    try {
      const text = await fs.readFile(file, "utf8");
      const parsed = JSON.parse(text) as unknown;
      return sanitizeState(parsed);
    } catch {
      return null;
    }
  }

  async function writeRaw(objectiveId: string, state: ObjectiveCliSessionState): Promise<void> {
    const file = recordPath(objectiveId);
    if (!file) return;
    const dir = storeDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(state), { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      await fs.rename(tmp, file);
    } catch (error) {
      await fs.unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  async function verifyHomeContained(home: string): Promise<string | null> {
    if (!path.isAbsolute(home)) return null;
    const root = runtimeRoot();
    return await resolveContained(root, home);
  }

  async function preflight(session: PersistedCliSession): Promise<boolean> {
    if (!UUID_RE.test(session.sessionId) || !path.isAbsolute(session.cwd)) return false;
    const safeHome = await verifyHomeContained(session.home);
    if (!safeHome) return false;
    if (session.runtime === "claude") {
      const projectsDir = path.join(safeHome, "projects");
      const candidate = path.join(projectsDir, claudeProjectKey(session.cwd), `${session.sessionId}.jsonl`);
      const resolved = await resolveContained(projectsDir, candidate);
      if (!resolved) return false;
      return await isValidJsonlFile(resolved);
    }
    if (session.runtime === "codex") {
      if (!session.storagePath) return true;
      const sessionsDir = path.join(safeHome, "sessions");
      const resolved = await resolveContained(sessionsDir, session.storagePath);
      if (!resolved) return false;
      return await isValidJsonlFile(resolved);
    }
    // antigravity
    const brainDir = path.join(safeHome, "antigravity-cli", "brain");
    const candidate = path.join(brainDir, session.sessionId);
    const resolved = await resolveContained(brainDir, candidate);
    if (!resolved) return false;
    try {
      return (await fs.lstat(resolved)).isDirectory();
    } catch {
      return false;
    }
  }

  async function removeArtifact(artifact: OwnedCliSessionArtifact): Promise<void> {
    if (!UUID_RE.test(artifact.sessionId)) return;
    const safeHome = await verifyHomeContained(artifact.home);
    if (!safeHome) return;

    if (artifact.runtime === "claude") {
      if (!path.isAbsolute(artifact.cwd)) return;
      const projectsDir = path.join(safeHome, "projects");
      const projectDir = path.join(projectsDir, claudeProjectKey(artifact.cwd));
      const jsonl = await resolveContained(projectsDir, path.join(projectDir, `${artifact.sessionId}.jsonl`));
      if (jsonl) {
        const stat = await fs.lstat(jsonl).catch(() => null);
        if (stat?.isFile()) await fs.unlink(jsonl).catch(() => undefined);
      }
      const subDir = await resolveContained(projectsDir, path.join(projectDir, artifact.sessionId));
      if (subDir) {
        const stat = await fs.lstat(subDir).catch(() => null);
        if (stat?.isDirectory()) await fs.rm(subDir, { recursive: true, force: true }).catch(() => undefined);
      }
      return;
    }

    if (artifact.runtime === "codex") {
      if (options.deleteCodexThread) {
        await options.deleteCodexThread({ codexHome: safeHome, threadId: artifact.sessionId }).catch(() => false);
      }
      if (artifact.storagePath) {
        const sessionsDir = path.join(safeHome, "sessions");
        const resolved = await resolveContained(sessionsDir, artifact.storagePath);
        if (resolved) {
          const stat = await fs.lstat(resolved).catch(() => null);
          if (stat?.isFile()) await fs.unlink(resolved).catch(() => undefined);
        }
      }
      return;
    }

    // antigravity: remove only this session's exact UUID files/dir inside isolated antigravity-cli/
    const cliRoot = path.join(safeHome, "antigravity-cli");
    const brainEntry = await resolveContained(path.join(cliRoot, "brain"), path.join(cliRoot, "brain", artifact.sessionId));
    if (brainEntry) {
      const stat = await fs.lstat(brainEntry).catch(() => null);
      if (stat?.isDirectory()) await fs.rm(brainEntry, { recursive: true, force: true }).catch(() => undefined);
    }
    for (const subdir of ["conversations", "annotations"] as const) {
      const dir = path.join(cliRoot, subdir);
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.name !== artifact.sessionId && !entry.name.startsWith(`${artifact.sessionId}.`)) continue;
        const resolved = await resolveContained(dir, path.join(dir, entry.name));
        if (!resolved) continue;
        const stat = await fs.lstat(resolved).catch(() => null);
        if (stat?.isFile()) await fs.unlink(resolved).catch(() => undefined);
        else if (stat?.isDirectory()) await fs.rm(resolved, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  async function pruneOwned(
    deduped: readonly OwnedCliSessionArtifact[],
    current: PersistedCliSession | null,
  ): Promise<readonly OwnedCliSessionArtifact[]> {
    if (deduped.length <= maxOwned) return deduped;
    const retained: OwnedCliSessionArtifact[] = [];
    const evicted: OwnedCliSessionArtifact[] = [];
    let excess = deduped.length - maxOwned;
    for (const entry of deduped) {
      const isCurrent = current !== null
        && entry.runtime === current.runtime
        && entry.home === current.home
        && entry.sessionId === current.sessionId;
      if (excess > 0 && !isCurrent) {
        evicted.push(entry);
        excess -= 1;
      } else {
        retained.push(entry);
      }
    }
    await Promise.all(evicted.map((artifact) => removeArtifact(artifact).catch(() => undefined)));
    return retained;
  }

  return {
    read: (objectiveId) => ordered(objectiveId, () => readRaw(objectiveId)),

    async evaluate(objectiveId, request) {
      const state = await ordered(objectiveId, () => readRaw(objectiveId));
      return evaluateResumeCandidate(state?.current, { ...request, now: now() }, policy);
    },

    preflight,

    record(objectiveId, session) {
      return ordered(objectiveId, async () => {
        if (!UUID_RE.test(session.sessionId)) return;
        const existing = await readRaw(objectiveId);
        const artifact: OwnedCliSessionArtifact = {
          runtime: session.runtime,
          home: session.home,
          cwd: session.cwd,
          sessionId: session.sessionId,
          ...(session.storagePath ? { storagePath: session.storagePath } : {}),
        };
        const priorOwned = existing?.owned ?? [];
        const deduped = priorOwned.filter(
          (entry) => !(entry.runtime === artifact.runtime && entry.home === artifact.home && entry.sessionId === artifact.sessionId),
        );
        deduped.push(artifact);
        const nextCurrent = isVerifiedAccountKey(session.accountKey) ? session : null;
        const owned = await pruneOwned(deduped, nextCurrent);
        await writeRaw(objectiveId, { version: 1, current: nextCurrent, owned });
      });
    },

    trackOwned(objectiveId, artifact) {
      return ordered(objectiveId, async () => {
        if (!UUID_RE.test(artifact.sessionId)) return;
        const existing = await readRaw(objectiveId);
        const priorOwned = existing?.owned ?? [];
        const deduped = priorOwned.filter(
          (entry) => !(entry.runtime === artifact.runtime && entry.home === artifact.home && entry.sessionId === artifact.sessionId),
        );
        deduped.push(artifact);
        const nextCurrent = existing?.current ?? null;
        const owned = await pruneOwned(deduped, nextCurrent);
        await writeRaw(objectiveId, { version: 1, current: nextCurrent, owned });
      });
    },

    clearCurrent(objectiveId) {
      return ordered(objectiveId, async () => {
        const existing = await readRaw(objectiveId);
        if (!existing || existing.current === null) return;
        await writeRaw(objectiveId, { version: 1, current: null, owned: existing.owned });
      });
    },

    purgeObjective(objectiveId) {
      return ordered(objectiveId, async () => {
        const existing = await readRaw(objectiveId);
        const artifacts: OwnedCliSessionArtifact[] = [...(existing?.owned ?? [])];
        if (existing?.current) {
          const cur = existing.current;
          const dup = artifacts.some((a) => a.runtime === cur.runtime && a.home === cur.home && a.sessionId === cur.sessionId);
          if (!dup) {
            artifacts.push({
              runtime: cur.runtime,
              home: cur.home,
              cwd: cur.cwd,
              sessionId: cur.sessionId,
              ...(cur.storagePath ? { storagePath: cur.storagePath } : {}),
            });
          }
        }
        await Promise.all(artifacts.map((artifact) => removeArtifact(artifact).catch(() => undefined)));
        const file = recordPath(objectiveId);
        if (file) await fs.unlink(file).catch(() => undefined);
      });
    },
  };
}

function isRuntime(v: unknown): v is RuntimeId {
  return v === "claude" || v === "codex" || v === "antigravity";
}
function isProvider(v: unknown): v is CliSessionProvider {
  return v === "claude" || v === "anthropic" || v === "codex" || v === "antigravity";
}
function isRole(v: unknown): v is CliSessionRole {
  return v === "commander" || v === "swarm-commander" || v === "member";
}
function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

function sanitizePersisted(raw: unknown): PersistedCliSession | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isRuntime(r.runtime) || !isProvider(r.provider) || !isRole(r.role)) return null;
  if (!nonEmpty(r.accountKey) || !isVerifiedAccountKey(r.accountKey) || !nonEmpty(r.home) || !nonEmpty(r.cwd) || !nonEmpty(r.sessionId) || !UUID_RE.test(r.sessionId)) return null;
  if (!nonEmpty(r.model) || typeof r.instructionsHash !== "string") return null;
  if (typeof r.lastActiveAt !== "number" || !Number.isFinite(r.lastActiveAt)) return null;
  if (typeof r.turns !== "number" || !Number.isFinite(r.turns) || r.turns < 0) return null;
  return {
    runtime: r.runtime,
    provider: r.provider,
    accountKey: r.accountKey,
    home: r.home,
    cwd: r.cwd,
    role: r.role,
    sessionId: r.sessionId,
    ...(nonEmpty(r.storagePath) ? { storagePath: r.storagePath } : {}),
    model: r.model,
    ...(r.effort === null || typeof r.effort === "string" ? { effort: r.effort } : {}),
    instructionsHash: r.instructionsHash,
    lastActiveAt: r.lastActiveAt,
    ...(typeof r.lastBoardUpdatedAt === "number" && Number.isFinite(r.lastBoardUpdatedAt) ? { lastBoardUpdatedAt: r.lastBoardUpdatedAt } : {}),
    ...(typeof r.lastContextTokens === "number" && Number.isFinite(r.lastContextTokens) && r.lastContextTokens >= 0 ? { lastContextTokens: r.lastContextTokens } : {}),
    turns: Math.floor(r.turns),
  };
}

function sanitizeOwned(raw: unknown): OwnedCliSessionArtifact | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!isRuntime(r.runtime) || !nonEmpty(r.home) || !nonEmpty(r.cwd) || !nonEmpty(r.sessionId) || !UUID_RE.test(r.sessionId)) return null;
  return {
    runtime: r.runtime,
    home: r.home,
    cwd: r.cwd,
    sessionId: r.sessionId,
    ...(nonEmpty(r.storagePath) ? { storagePath: r.storagePath } : {}),
  };
}

function sanitizeState(raw: unknown): ObjectiveCliSessionState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) return null;
  const current = r.current === null ? null : sanitizePersisted(r.current);
  const owned = Array.isArray(r.owned) ? r.owned.map(sanitizeOwned).filter((x): x is OwnedCliSessionArtifact => x !== null) : [];
  return { version: 1, current, owned };
}
