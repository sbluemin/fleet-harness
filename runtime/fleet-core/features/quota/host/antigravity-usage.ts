import path from "node:path";
import { isolatedAgentEnv } from "@fleet-console/agent-runtime";
import os from "node:os";

import {
  isSupportedAgyVersion,
  locateAgyExecutable,
  parseAgyVersion,
  withAgyAutoUpdateDisabled,
  type AgyExecutable,
} from "@fleet-console/agent-runtime/antigravity";
import {
  CATALOG_MODELS,
  HOUR_MS,
  WEEK_MS,
  object as asRecord,
  poolQuotaScope,
  safeTimestamp,
  windowPeriod,
} from "@fleet-console/models";
import type { OwnedProcessPort } from "@fleet-console/process";
import type {
  ProviderDto,
  QuotaScope,
  QuotaWindow,
  QuotaWindowPeriod,
  WindowDurationBasis,
  WindowId,
} from "@fleet-console/protocol/features/models/shared/quota";

import { ANTIGRAVITY_MAX_WINDOWS, type AntigravityErrorCode } from "./antigravity-cache.js";

export const ANTIGRAVITY_VERSION_TIMEOUT_MS = 5_000;
export const ANTIGRAVITY_LOGIN_STATUS_TIMEOUT_MS = 5_000;
export const ANTIGRAVITY_USAGE_TIMEOUT_MS = 15_000;
export const ANTIGRAVITY_WSL_LIST_TIMEOUT_MS = 3_000;

const MAX_OUTPUT_BYTES = 512 * 1024;
const KILL_GRACE_MS = 500;
const LABEL_MAX_LENGTH = 40;
const SAFE_LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 .+-]{0,39}$/;
const WSL_UNC_PATTERN = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\/]+)/i;
const DURATION_MS_PATTERN = /\b(\d+)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks)\b/;

export interface AntigravityCommandRunRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly abortOnInteractiveSignIn?: boolean;
  readonly stdoutFormat?: "wsl-list";
}

export interface AntigravityCommandRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly interactiveSignIn?: boolean;
  readonly spawnError?: boolean;
  readonly spawnErrorCode?: string;
}

type RunCommand = (request: AntigravityCommandRunRequest) => Promise<AntigravityCommandRunResult>;

export type AntigravityUsageDeps = ({ processes: OwnedProcessPort; runCommand?: never } | { runCommand: RunCommand; processes?: never }) & {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly runtimeHome: string;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
  readonly versionTimeoutMs?: number;
  readonly loginStatusTimeoutMs?: number;
  readonly usageTimeoutMs?: number;
  /** Optional executable override; defaults to `env.AGY_BIN`. */
  readonly executableOverride?: () => string | undefined;
  /** Optional test seam for resolving the `agy` binary in Console's own environment. */
  readonly locateExecutable?: (options: {
    readonly env: NodeJS.ProcessEnv;
    readonly platform: NodeJS.Platform;
    readonly homeDir?: string;
    readonly override?: string;
  }) => AgyExecutable | undefined;
  /** Optional test seam for listing currently running WSL distros without waking stopped ones. */
  readonly listRunningWslDistros?: () => Promise<readonly string[]>;
  /** Optional latch store; defaults to process-lifetime set that blocks a runtime after a model turn misfire. */
  readonly latch?: Set<string>;
};

const processLatchedRuntimes = new Set<string>();

/**
 * Reads Antigravity quota strictly through the official installed `agy` CLI in Console's local
 * execution environment: `agy --version`, then `agy login --status`, then one `agy usage --json`,
 * each with `AGY_CLI_DISABLE_AUTO_UPDATE=true`. The quota host calls this on its 15-minute poll and
 * on a manual refresh, one run at a time.
 *
 * Never reads OAuth tokens, touches keychains directly, calls internal APIs, wakes stopped WSL
 * distributions, or retries `agy usage` within one read.
 */
export async function readAntigravityUsage(deps: AntigravityUsageDeps): Promise<ProviderDto> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const latch = deps.latch ?? processLatchedRuntimes;
  const runCommand: RunCommand = deps.runCommand ?? ((request) => runAgyProcess(deps.processes, request));

  const resolved = await resolveAntigravityCommand(deps, platform, env, runCommand);
  if ("failure" in resolved) return resolved.failure;
  const { executable, runtimeKey } = resolved;

  if (latch.has(runtimeKey)) {
    return errorResult("antigravity_model_turn_latched");
  }

  const childEnv = agyAuthEnv(env, deps.runtimeHome);
  const cwd = deps.cwd ?? os.tmpdir();
  const versionTimeoutMs = positiveTimeout(deps.versionTimeoutMs, ANTIGRAVITY_VERSION_TIMEOUT_MS);
  const loginStatusTimeoutMs = positiveTimeout(deps.loginStatusTimeoutMs, ANTIGRAVITY_LOGIN_STATUS_TIMEOUT_MS);
  const usageTimeoutMs = positiveTimeout(deps.usageTimeoutMs, ANTIGRAVITY_USAGE_TIMEOUT_MS);

  // 1. Version gate: Fleet runs no agy older than `AGY_MIN_VERSION`, the first with `agy usage` and `agy login --status`.
  const versionRun = await runCommand({
    command: executable.command,
    args: [...executable.prefixArgs, "--version"],
    cwd,
    env: childEnv,
    timeoutMs: versionTimeoutMs,
    ...(deps.signal ? { signal: deps.signal } : {}),
  });

  const versionFailure = runFailure(versionRun);
  if (versionFailure) return versionFailure;
  if (versionRun.exitCode !== 0) {
    return errorResult("antigravity_refresh_failed");
  }

  const version = parseAgyVersion(`${versionRun.stdout}\n${versionRun.stderr}`);
  if (!version || !isSupportedAgyVersion(version)) {
    return errorResult("antigravity_unsupported_version");
  }

  // 2. Sign-in check by exit code alone (0 signed in, 1 not), never by matching its wording. A signed-out
  // account stops here, so `agy usage` never starts a sign-in.
  const loginRun = await runCommand({
    command: executable.command,
    args: [...executable.prefixArgs, "login", "--status"],
    cwd,
    env: childEnv,
    timeoutMs: loginStatusTimeoutMs,
    ...(deps.signal ? { signal: deps.signal } : {}),
    abortOnInteractiveSignIn: true,
  });
  if (loginRun.interactiveSignIn) return loginRequiredResult();
  const loginFailure = runFailure(loginRun);
  if (loginFailure) return loginFailure;
  if (loginRun.exitCode === 1) return loginRequiredResult();
  if (loginRun.exitCode !== 0) return errorResult("antigravity_refresh_failed");

  // 3. A single `agy usage --json` run bounded by the host-side timeout (no retry).
  const usageRun = await runCommand({
    command: executable.command,
    args: [...executable.prefixArgs, "usage", "--json"],
    cwd,
    env: childEnv,
    timeoutMs: usageTimeoutMs,
    ...(deps.signal ? { signal: deps.signal } : {}),
    abortOnInteractiveSignIn: true,
  });

  // 4. Model-turn misfire latch takes priority even on timeout or non-zero exit so quota cannot be burned repeatedly.
  if (stdoutShowsModelTurn(usageRun.stdout)) {
    latch.add(runtimeKey);
    return errorResult("antigravity_model_turn_latched");
  }

  if (usageRun.interactiveSignIn) return loginRequiredResult();
  const usageFailure = runFailure(usageRun);
  if (usageFailure) return usageFailure;

  const parsed = parseAntigravityUsageOutput(usageRun.stdout, usageRun.stderr, usageRun.exitCode, now());
  if (parsed.kind === "model_turn") {
    latch.add(runtimeKey);
    return errorResult("antigravity_model_turn_latched");
  }
  return parsed.dto;
}

export type ParsedAntigravityUsageOutcome =
  | { readonly kind: "result"; readonly dto: ProviderDto }
  | { readonly kind: "model_turn" };

/**
 * Pure parser for `agy usage --json` output.
 * Reads structured `command.data.groups[].buckets` only — never scrapes `response` text.
 * A bucket without `remaining_fraction` is kept with its usage unknown (no `usedPercent`). The entire payload is
 * rejected if a present `remaining_fraction` is not a number in [0, 1], a `reset_time` is unreadable, there are no
 * buckets, or there are more than 8.
 */
export function parseAntigravityUsageOutput(
  stdout: string,
  stderr = "",
  exitCode: number | null = 0,
  fetchedAt = Date.now(),
): ParsedAntigravityUsageOutcome {
  if (stdoutShowsModelTurn(stdout)) {
    return { kind: "model_turn" };
  }

  const payload = parseSingleJsonObject(stdout);
  if (payload !== null) {
    if (isPayloadModelTurn(payload)) {
      return { kind: "model_turn" };
    }
    if (isPayloadTimeout(payload)) {
      return { kind: "result", dto: errorResult("antigravity_timeout") };
    }
    const authStatus = payloadAuthStatus(payload);
    if (authStatus !== null) {
      return { kind: "result", dto: { status: authStatus, message: "antigravity_login_required" } };
    }
    if (exitCode !== null && exitCode !== 0) {
      if (isTimeoutText(stderr)) return { kind: "result", dto: errorResult("antigravity_timeout") };
      return { kind: "result", dto: errorResult("antigravity_refresh_failed") };
    }
    if (!isAcceptablePayloadStatus(payload.status)) {
      return { kind: "result", dto: errorResult("antigravity_refresh_failed") };
    }
    const windows = extractQuotaWindows(payload, fetchedAt);
    if (!windows) {
      return { kind: "result", dto: errorResult("antigravity_invalid_response") };
    }
    return {
      kind: "result",
      dto: {
        status: "ok",
        windows,
        fetchedAt,
      },
    };
  }

  // Sign-in was settled by `agy login --status`; unstructured output is not read for it.
  if (isTimeoutText(stderr) || isTimeoutText(stdout)) {
    return { kind: "result", dto: errorResult("antigravity_timeout") };
  }
  if (exitCode !== null && exitCode !== 0) {
    return { kind: "result", dto: errorResult("antigravity_refresh_failed") };
  }
  return { kind: "result", dto: errorResult("antigravity_invalid_response") };
}

/** Checks stdout (single JSON or NDJSON lines) for evidence that the usage read ran as a model turn. */
export function stdoutShowsModelTurn(stdout: string): boolean {
  const trimmed = stdout.trim();
  if (!trimmed) return false;
  const single = parseSingleJsonObject(trimmed);
  if (single !== null) return isPayloadModelTurn(single);

  // Guard against NDJSON / stream-json model turn output.
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { continue; }
    const obj = asRecord(parsed);
    if (!obj) continue;
    if (isPayloadModelTurn(obj)) return true;
    const type = typeof obj.type === "string" ? obj.type.trim().toLowerCase() : "";
    const role = typeof obj.role === "string" ? obj.role.trim().toLowerCase() : "";
    if (
      type === "assistant"
      || type === "turn_complete"
      || type === "model_turn"
      || (type === "message" && role === "assistant")
    ) {
      return true;
    }
  }
  return false;
}

export function wslDistroFromUncPath(candidate: string): string | undefined {
  const match = WSL_UNC_PATTERN.exec(candidate.trim());
  return match?.[1] || undefined;
}

export function decodeWslListOutput(buffer: Buffer): string[] {
  const hasNulls = buffer.includes(0);
  const text = (hasNulls || (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe))
    ? buffer.toString("utf16le")
    : buffer.toString("utf8");
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\0/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

// ── Resolution & WSL sleep protection ─────────────────────────────────────────

/** Login uses the same executable, including the stopped-WSL guard, as quota. */
/** login, logout and usage lack acp's --gemini-dir switch. Do not change the ACP process HOME. */
export function agyAuthEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  if (!home || !path.isAbsolute(home)) throw new Error("Invalid Antigravity home");
  const clean = isolatedAgentEnv(env);
  for (const key of Object.keys(clean)) if (/^(HOME|USERPROFILE)$/i.test(key)) delete clean[key];
  return withAgyAutoUpdateDisabled({ ...clean, HOME: home, USERPROFILE: home });
}

export async function resolveAgyForAuth(processes: OwnedProcessPort): Promise<AgyExecutable | undefined> {
  const result = await resolveAntigravityCommand({ processes }, process.platform, process.env, (request) => runAgyProcess(processes, request));
  return "failure" in result ? undefined : result.executable;
}

async function resolveAntigravityCommand(
  deps: Omit<AntigravityUsageDeps, "runtimeHome">,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  runCommand: RunCommand,
): Promise<{ readonly executable: AgyExecutable; readonly runtimeKey: string } | { readonly failure: ProviderDto }> {
  const rawOverride = deps.executableOverride ? deps.executableOverride() : env.AGY_BIN?.trim() || undefined;
  const override = rawOverride?.trim() || undefined;

  let cachedRunningWsl: Promise<ReadonlySet<string>> | undefined;
  const runningWslSet = (): Promise<ReadonlySet<string>> => {
    cachedRunningWsl ??= (deps.listRunningWslDistros?.() ?? listRunningWslDistrosOnHost(env, runCommand))
      .then((list) => new Set(list.map((name) => name.trim().toLowerCase()).filter(Boolean)))
      .catch(() => new Set<string>());
    return cachedRunningWsl;
  };

  let lookupEnv = env;
  if (platform === "win32") {
    if (override) {
      // Guard against waking a stopped WSL distro when AGY_BIN points to a WSL UNC path.
      const uncDistro = wslDistroFromUncPath(override);
      if (uncDistro) {
        const running = await runningWslSet();
        if (!running.has(uncDistro.toLowerCase())) {
          return { failure: errorResult("antigravity_wsl_stopped") };
        }
      }
    } else {
      // Strip PATH/LOCALAPPDATA entries pointing at stopped WSL distros before fs.existsSync probes them.
      lookupEnv = await stripStoppedWslEntriesFromEnv(env, runningWslSet);
    }
  }

  const locate = deps.locateExecutable ?? locateAgyExecutable;
  const executable = locate({
    env: lookupEnv,
    platform,
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
    ...(override !== undefined ? { override } : {}),
  });
  if (!executable) {
    return { failure: errorResult("antigravity_unavailable") };
  }
  return { executable, runtimeKey: buildRuntimeKey(platform, executable) };
}

async function stripStoppedWslEntriesFromEnv(
  env: NodeJS.ProcessEnv,
  runningWslSet: () => Promise<ReadonlySet<string>>,
): Promise<NodeJS.ProcessEnv> {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path");
  const rawPath = pathKey ? env[pathKey] ?? "" : "";
  const entries = rawPath.split(";");
  const localAppData = env.LOCALAPPDATA ?? "";
  const hasAnyWslUnc = entries.some((entry) => wslDistroFromUncPath(entry) !== undefined)
    || wslDistroFromUncPath(localAppData) !== undefined;
  if (!hasAnyWslUnc) return env;

  const running = await runningWslSet();
  const next: NodeJS.ProcessEnv = { ...env };
  if (pathKey) {
    next[pathKey] = entries
      .filter((entry) => {
        const distro = wslDistroFromUncPath(entry);
        return distro === undefined || running.has(distro.toLowerCase());
      })
      .join(";");
  }
  const appDataDistro = wslDistroFromUncPath(localAppData);
  if (appDataDistro && !running.has(appDataDistro.toLowerCase())) {
    delete next.LOCALAPPDATA;
  }
  return next;
}

async function listRunningWslDistrosOnHost(env: NodeJS.ProcessEnv, run: RunCommand): Promise<readonly string[]> {
  const result = await run({ command: "wsl.exe", args: ["--list", "--quiet", "--running"], cwd: os.tmpdir(), env,
    timeoutMs: ANTIGRAVITY_WSL_LIST_TIMEOUT_MS, stdoutFormat: "wsl-list" });
  return result.exitCode === 0 && !result.timedOut ? result.stdout.split("\n") : [];
}

function buildRuntimeKey(platform: NodeJS.Platform, executable: AgyExecutable): string {
  const cmd = platform === "win32" ? executable.command.toLowerCase() : executable.command;
  return `${platform}:${cmd}:${executable.prefixArgs.join("\0")}`;
}

// ── Subprocess execution ──────────────────────────────────────────────────────

function runAgyProcess(processes: OwnedProcessPort, request: AntigravityCommandRunRequest): Promise<AntigravityCommandRunResult> {
  return new Promise((resolve) => {
    if (request.signal?.aborted) {
      resolve({ stdout: "", stderr: "", exitCode: null, timedOut: true });
      return;
    }

    let settled = false;
    const stdoutChunks: Buffer[] = [];
    const readStdout = (): string => {
      const bytes = Buffer.concat(stdoutChunks);
      return request.stdoutFormat === "wsl-list" ? decodeWslListOutput(bytes).join("\n") : bytes.toString("utf8");
    };
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let interactiveSignIn = false;
    let killGraceTimer: ReturnType<typeof setTimeout> | undefined;

    const child = processes.spawnOwned({ command: request.command, args: request.args,
      cwd: request.cwd, env: request.env, stdin: "ignore" });

    const terminate = (): void => {
      if (!killGraceTimer) {
        child.killGroup("SIGTERM");
        killGraceTimer = setTimeout(() => {
          child.killGroup("SIGKILL");
          // Waiting for pipe closure must not hold subsequent manual refreshes indefinitely.
          finish({ stdout: readStdout(), stderr, exitCode: null, timedOut, interactiveSignIn });
        }, KILL_GRACE_MS);
        killGraceTimer.unref?.();
      }
    };

    const cleanup = (): void => {
      clearTimeout(timeoutTimer);
      if (killGraceTimer) clearTimeout(killGraceTimer);
      request.signal?.removeEventListener("abort", onAbort);
    };

    const finish = (result: AntigravityCommandRunResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = (): void => {
      timedOut = true;
      terminate();
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, request.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
      if (remaining > 0) {
        stdoutChunks.push(buf.subarray(0, remaining));
        stdoutBytes += Math.min(buf.length, remaining);
      }
    });

    child.stderr?.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      const remaining = MAX_OUTPUT_BYTES - stderrBytes;
      if (remaining > 0) {
        stderr += buf.subarray(0, remaining).toString("utf8");
        stderrBytes += Math.min(buf.length, remaining);
      }
      if (request.abortOnInteractiveSignIn && !interactiveSignIn && stderrShowsInteractiveSignIn(stderr)) {
        interactiveSignIn = true;
        terminate();
      }
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      finish({
        stdout: readStdout(),
        stderr,
        exitCode: null,
        timedOut,
        interactiveSignIn,
        spawnError: true,
        ...(typeof error.code === "string" ? { spawnErrorCode: error.code } : {}),
      });
    });

    child.on("close", (code: number | null) => {
      finish({
        stdout: readStdout(),
        stderr,
        exitCode: code,
        timedOut,
        interactiveSignIn,
      });
    });
  });
}

// ── Classification & JSON schema parsing ──────────────────────────────────────

function errorResult(message: AntigravityErrorCode): ProviderDto {
  return { status: "error", message };
}

/** Timeout and spawn failure of one CLI step, as fixed codes. */
function runFailure(run: AntigravityCommandRunResult): ProviderDto | undefined {
  if (run.timedOut) return errorResult("antigravity_timeout");
  if (run.spawnError) return errorResult(run.spawnErrorCode === "ENOENT" ? "antigravity_unavailable" : "antigravity_refresh_failed");
  return undefined;
}

function loginRequiredResult(): ProviderDto {
  return { status: "signed_out", message: "antigravity_login_required" };
}

function positiveTimeout(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

function parseSingleJsonObject(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function normalizedCommandName(command: Record<string, unknown> | null): string | undefined {
  if (!command || typeof command.name !== "string") return undefined;
  const normalized = command.name.trim().toLowerCase().replace(/^\/+/, "");
  return normalized.length > 0 ? normalized : undefined;
}

function hasPositiveTokenUsage(usage: Record<string, unknown> | null): boolean {
  if (!usage) return false;
  for (const key of ["input_tokens", "output_tokens", "thinking_tokens", "cache_read_tokens", "total_tokens"] as const) {
    const value = usage[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return true;
  }
  return false;
}

function isPayloadModelTurn(payload: Record<string, unknown>): boolean {
  if (typeof payload.num_turns === "number" && Number.isFinite(payload.num_turns) && payload.num_turns > 0) {
    return true;
  }
  if (hasPositiveTokenUsage(asRecord(payload.usage))) {
    return true;
  }
  const command = asRecord(payload.command);
  if (normalizedCommandName(command) === "usage") {
    return false;
  }
  // If no usage command ran and this is not a recognized auth/timeout/error status, a populated
  // conversation_id or assistant response indicates the read was sent to the model as a prompt.
  if (payloadAuthStatus(payload) !== null || isPayloadTimeout(payload)) {
    return false;
  }
  const status = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
  const isErrorStatus = status === "error" || status === "failed" || status === "auth_error" || status === "flag_error";
  if (isErrorStatus) return false;

  const hasConversationId = typeof payload.conversation_id === "string" && payload.conversation_id.trim().length > 0;
  const hasResponse = typeof payload.response === "string" && payload.response.trim().length > 0;
  return hasConversationId || (hasResponse && (status === "" || isAcceptablePayloadStatus(payload.status)));
}

function isPayloadTimeout(payload: Record<string, unknown>): boolean {
  const finished = typeof payload.finished_reason === "string" ? payload.finished_reason.trim().toLowerCase() : "";
  const status = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
  return finished === "print_timeout" || finished === "timeout" || status === "print_timeout" || status === "timeout";
}

function payloadAuthStatus(payload: Record<string, unknown>): "signed_out" | "expired" | null {
  const status = typeof payload.status === "string" ? payload.status.trim().toLowerCase() : "";
  const errorText = [
    typeof payload.error === "string" ? payload.error : "",
    typeof asRecord(payload.error)?.message === "string" ? String(asRecord(payload.error)?.message) : "",
    typeof asRecord(payload.error)?.short_error === "string" ? String(asRecord(payload.error)?.short_error) : "",
    // Only inspect `response` for login markers when structured `command` data is absent.
    asRecord(payload.command) === null && typeof payload.response === "string" ? payload.response : "",
  ].join("\n");

  if (isExpiredText(errorText)) return "expired";
  if (status === "auth_error" || status === "unauthenticated" || isLoginRequiredText(errorText)) {
    return "signed_out";
  }
  return null;
}

function isAcceptablePayloadStatus(status: unknown): boolean {
  if (status === undefined || status === null) return true;
  if (typeof status !== "string") return false;
  const normalized = status.trim().toLowerCase();
  return normalized === "" || normalized === "ok" || normalized === "success" || normalized === "completed";
}

function stderrShowsInteractiveSignIn(stderr: string): boolean {
  return /(?:https?:\/\/accounts\.google\.com|opening\s+(?:your\s+)?browser|waiting\s+for\s+(?:browser\s+)?(?:sign[- ]?in|auth(?:entication)?|login)|launch\s+the\s+cli\s+without\s+arguments\s+to\s+sign\s+in|please\s+sign\s+in\s+to\s+view\s+account\s+usage|press\s+enter\s+to\s+open\s+browser|complete\s+sign[- ]?in\s+in\s+(?:your\s+)?browser)/i.test(stderr);
}

function isLoginRequiredText(text: string): boolean {
  if (!text) return false;
  return /(?:not\s+signed\s+in|please\s+sign\s+in|launch\s+the\s+cli\s+without\s+arguments\s+to\s+sign\s+in|auth_error|authentication\s+required|unauthenticated|login\s+required|run\s+[`'"]?agy(?:\s+login)?[`'"]?\s+to\s+sign\s+in|https?:\/\/accounts\.google\.com|opening\s+(?:your\s+)?browser)/i.test(text);
}

function isExpiredText(text: string): boolean {
  if (!text) return false;
  return /(?:token\s+expired|credentials?\s+(?:have\s+)?expired|session\s+expired|expired\s+or\s+revoked|refresh\s+token\s+(?:invalid|revoked))/i.test(text);
}

function isTimeoutText(text: string): boolean {
  if (!text) return false;
  return /(?:\bprint\s+timeout\b|\bprint_timeout\b|\bdeadline\s+exceeded\b)/i.test(text);
}

// ── `command.data.groups[].buckets[]` → `QuotaWindow[]` ───────────────────────

function extractQuotaWindows(payload: Record<string, unknown>, fetchedAt: number): readonly QuotaWindow[] | null {
  const command = asRecord(payload.command);
  if (normalizedCommandName(command) !== "usage") return null;
  const data = asRecord(command?.data);
  if (!data || !Array.isArray(data.groups)) return null;

  const groups = data.groups;
  const multiGroup = groups.length > 1;
  const windows: QuotaWindow[] = [];

  for (const rawGroup of groups) {
    const group = asRecord(rawGroup);
    if (!group || !Array.isArray(group.buckets)) return null;
    const groupName = sanitizeLabelText(group.name);
    // A missing or unrecognizable group is not evidence of a provider-wide allowance.
    const groupScope = catalogModelScope(group.name) ?? (groupName ? poolScope(groupName) : undefined) ?? "pool:unknown";

    for (const rawBucket of group.buckets) {
      // Reject responses exceeding the window cap as a whole rather than silently truncating.
      if (windows.length >= ANTIGRAVITY_MAX_WINDOWS) return null;
      const bucket = asRecord(rawBucket);
      if (!bucket) return null;

      // agy omits `remaining_fraction` when it does not know it: keep the bucket with its usage unknown. A present value
      // that is not a number in [0, 1] rejects the whole payload rather than partially succeeding.
      const fraction = bucket.remaining_fraction;
      let usedPercent: number | undefined;
      if (fraction !== undefined && fraction !== null) {
        if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return null;
        usedPercent = usedPercentFromRemainingFraction(fraction);
      }
      const hasResetTime = bucket.reset_time !== undefined && bucket.reset_time !== null
        && (typeof bucket.reset_time !== "string" || bucket.reset_time.trim().length > 0);
      const resetsAt = safeTimestamp(bucket.reset_time);
      if (hasResetTime && resetsAt === undefined) return null;

      const rawBucketName = sanitizeLabelText(bucket.name);
      const bucketName = normalizeBucketLabelName(rawBucketName);
      const bucketId = typeof bucket.id === "string" ? bucket.id.trim() : "";
      const windowRaw = typeof bucket.window === "string" ? bucket.window.trim() : "";
      const id = inferWindowId(windowRaw, rawBucketName ?? "", bucketId);
      const period = inferWindowPeriod(windowRaw, rawBucketName ?? "", bucketId, resetsAt, fetchedAt);
      const label = buildWindowLabel(groupName, bucketName, id, multiGroup);
      const explicitModel = bucket.model_id ?? bucket.modelId ?? bucket.model;
      const cadence = rawBucketName ? classifyCadence(rawBucketName) : classifyCadence(bucketId);
      const scope = explicitModel !== undefined
        ? catalogModelScope(explicitModel) ?? "model:unknown"
        : catalogModelScope(bucketId) ?? catalogModelScope(bucket.name)
          ?? (cadence || rawBucketName === groupName || !rawBucketName && !bucketId ? groupScope : "model:unknown");

      // Emit strictly the cache-preserved QuotaWindow fields (`id`, `usedPercent?`, `scope?`, `label?`, `resetsAt?`, `period?`).
      windows.push({
        id,
        ...(usedPercent !== undefined ? { usedPercent } : {}),
        ...(scope ? { scope } : {}),
        ...(label ? { label } : {}),
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(period ? { period } : {}),
      });
    }
  }

  return windows.length > 0 ? windows : null;
}

function inferWindowId(windowRaw: string, bucketName: string, bucketId: string): WindowId {
  const fromWindow = classifyCadence(windowRaw);
  if (fromWindow) return fromWindow;
  const fromName = classifyCadence(bucketName);
  if (fromName) return fromName;
  const fromId = classifyCadence(bucketId);
  if (fromId) return fromId;
  return bucketName || bucketId ? "model" : "cycle";
}

function parseNumericDurationMs(raw: string): number | undefined {
  const text = raw.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!text) return undefined;
  // Numeric duration strings (e.g. "5h", "5 hours", "7d", "7 days", "1 week", "24h", "30 days", "18000s").
  const match = DURATION_MS_PATTERN.exec(text);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2]!;
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const ms = unit.startsWith("s")
    ? amount * 1_000
    : unit.startsWith("m")
      ? amount * 60_000
      : unit.startsWith("h")
        ? amount * HOUR_MS
        : unit.startsWith("d")
          ? amount * 24 * HOUR_MS
          : amount * WEEK_MS;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

function parseNamedDurationMs(raw: string): number | undefined {
  const text = raw.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!text) return undefined;
  if (/\bfive\s+hour\b/.test(text)) return 5 * HOUR_MS;
  if (/\b(?:weekly|seven\s+day|one\s+week)\b/.test(text)) return WEEK_MS;
  if (/\b(?:daily|one\s+day)\b/.test(text)) return 24 * HOUR_MS;
  return undefined;
}

/**
 * Only attaches `period` when a verified exact duration exists and any present `resetsAt`
 * is consistent with an active fixed window `(fetchedAt, fetchedAt + durationMs]`.
 * Never invents a period for ambiguous keywords (`session`, `rolling`, `monthly`, `cycle`).
 */
function inferWindowPeriod(
  windowRaw: string,
  bucketName: string,
  bucketId: string,
  resetsAt: number | undefined,
  fetchedAt: number,
): QuotaWindowPeriod | undefined {
  let durationMs: number | undefined;
  let durationBasis: WindowDurationBasis | undefined;
  if (windowRaw.length > 0) {
    const numeric = parseNumericDurationMs(windowRaw);
    if (numeric !== undefined) {
      durationMs = numeric;
      durationBasis = "upstream";
    } else {
      const named = parseNamedDurationMs(windowRaw);
      if (named !== undefined) {
        durationMs = named;
        durationBasis = "catalog";
      } else {
        return undefined;
      }
    }
  } else {
    const inferred = parseNumericDurationMs(bucketName)
      ?? parseNamedDurationMs(bucketName)
      ?? parseNumericDurationMs(bucketId)
      ?? parseNamedDurationMs(bucketId);
    if (inferred === undefined) return undefined;
    durationMs = inferred;
    durationBasis = "catalog";
  }

  if (resetsAt !== undefined && (resetsAt <= fetchedAt || resetsAt - fetchedAt > durationMs)) {
    return undefined;
  }
  return windowPeriod(durationMs, durationBasis, resetsAt);
}

function classifyCadence(raw: string): WindowId | undefined {
  const durationMs = parseNumericDurationMs(raw);
  if (durationMs !== undefined) {
    const hours = durationMs / HOUR_MS;
    if (hours <= 20) return "session";
    if (hours >= 5 * 24 && hours <= 10 * 24) return "weekly";
    return "cycle";
  }

  const text = raw.trim().toLowerCase().replace(/[_-]+/g, " ");
  if (!text) return undefined;
  if (/\b(?:session|five\s+hour|hourly|short)\b/.test(text)) return "session";
  if (/\b(?:weekly|seven\s+day|one\s+week)\b/.test(text)) return "weekly";
  if (/\b(?:daily|one\s+day|monthly|cycle)\b/.test(text)) return "cycle";
  return undefined;
}

const GENERIC_GROUP_NAMES = new Set(["usage", "quota", "account", "account usage", "overall", "all", "default"]);
const GENERIC_CADENCE_NAMES = new Set([
  "session",
  "5h",
  "5-hour",
  "5 hour",
  "5 hours",
  "five hour",
  "five-hour",
  "weekly",
  "7d",
  "7-day",
  "7 day",
  "7 days",
  "seven day",
  "seven-day",
  "1 week",
  "one week",
  "one-week",
  "daily",
  "24h",
  "one day",
  "one-day",
  "cycle",
  "monthly",
]);

function normalizeBucketLabelName(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const stripped = value
    .replace(/\s+limit(?:\s+remaining)?$/i, "")
    .replace(/\s+remaining$/i, "")
    .trim();
  return stripped.length > 0 ? stripped : value;
}

function buildWindowLabel(
  groupName: string | undefined,
  bucketName: string | undefined,
  id: WindowId,
  multiGroup: boolean,
): string | undefined {
  const effectiveGroup = groupName && !GENERIC_GROUP_NAMES.has(groupName.toLowerCase()) ? groupName : undefined;
  const bucketIsGenericCadence = bucketName !== undefined && GENERIC_CADENCE_NAMES.has(bucketName.toLowerCase());

  if (!multiGroup && !effectiveGroup && bucketIsGenericCadence && id !== "model") {
    return undefined;
  }

  if (effectiveGroup && bucketName) {
    const gLower = effectiveGroup.toLowerCase();
    const bLower = bucketName.toLowerCase();
    if (bLower.includes(gLower)) return finalizeSafeLabel(bucketName);
    if (gLower.includes(bLower)) return finalizeSafeLabel(effectiveGroup);
    return finalizeSafeLabel(`${effectiveGroup} - ${bucketName}`);
  }
  if (bucketName) return finalizeSafeLabel(bucketName);
  if (effectiveGroup) return finalizeSafeLabel(effectiveGroup);
  return undefined;
}

function finalizeSafeLabel(value: string): string | undefined {
  const trimmed = value.trim();
  let bounded = trimmed;
  if (bounded.length > LABEL_MAX_LENGTH) {
    const slice = bounded.slice(0, LABEL_MAX_LENGTH);
    const nextChar = bounded[LABEL_MAX_LENGTH];
    if (nextChar !== undefined && !/[\s.-]/.test(nextChar)) {
      const lastBreak = Math.max(slice.lastIndexOf(" "), slice.lastIndexOf("-"));
      bounded = lastBreak > 0 ? slice.slice(0, lastBreak) : slice;
    } else {
      bounded = slice;
    }
  }
  const cleaned = bounded.replace(/[\s.-]+$/, "").trim();
  if (!cleaned || !SAFE_LABEL_PATTERN.test(cleaned)) return undefined;
  return cleaned;
}

function usedPercentFromRemainingFraction(fraction: number): number {
  // Keep even tiny positive remainders distinct from exhaustion.
  return fraction === 0 ? 100 : Math.min(100 - Number.EPSILON * 100, 100 - fraction * 100);
}

/** Only catalog identities may replace the group binding. Never persist opaque CLI bucket ids. */
function catalogModelScope(value: unknown): QuotaScope | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase().replace(/ +/g, "-");
  const model = CATALOG_MODELS.find(entry => entry.provider === "antigravity" && (
    entry.id === key || entry.upstreamId === key || entry.displayName.toLowerCase() === `antigravity-${key}`
  ));
  return model?.upstreamId ? `model:${model.upstreamId}` : undefined;
}

function sanitizeLabelText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!raw) return undefined;
  if (/^bearer /i.test(raw)) return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) return undefined;
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(raw)) return undefined;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(raw)) return undefined;
  if (/(?:^[A-Za-z]:\\|^\\\\|^\/(?:Users|home|var|tmp|private|etc|opt)\/)/.test(raw)) return undefined;
  // Normalize separators (`·`, `/`, `—`, `–`, `:`, parentheses, underscores) into cache-safe ASCII characters.
  const normalized = raw
    .replace(/[·•–—/:|]+/g, " - ")
    .replace(/[_()[\]{},]+/g, " ")
    .replace(/[^A-Za-z0-9 .+-]+/g, "")
    .replace(/\s*-\s*(?:-\s*)+/g, " - ")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[\s.-]+$/, "")
    .trim();
  return normalized.length > 0 ? normalized : undefined;
}

function poolScope(raw: string): QuotaScope | undefined {
  const scope = poolQuotaScope(raw);
  if (!scope) return undefined;
  // Proven Antigravity Gemini group spellings map to the catalog's `pool:gemini`;
  // ambiguous or unproven group names keep their own slug and remain unknown to routing.
  return scope === "pool:gemini-models" ? "pool:gemini" : scope;
}
