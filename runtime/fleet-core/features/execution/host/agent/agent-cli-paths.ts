import fs from "node:fs";
import path from "node:path";

import { resolvePathBinary, type ResolvedBinary } from "@fleet-console/process";
import { createDurableJsonStore } from "@fleet-console/infra";

export const AGENT_CLI_COMMANDS = ["claude"] as const;
const STORED_AGENT_CLI_COMMANDS = ["claude", "codex"] as const;

export type AgentCliPathError =
  | "path_not_absolute"
  | "path_not_found"
  | "path_not_executable"
  | "path_not_file"
  | "probe_failed";

export interface AgentCliPathsData {
  readonly version: 1;
  readonly paths: Readonly<Record<string, string>>;
}

export interface AgentCliBinaryResolution {
  readonly resolved: ResolvedBinary | undefined;
  readonly source: "env" | "user" | "path" | "fallback" | null;
  readonly error: Exclude<AgentCliPathError, "probe_failed"> | null;
  readonly launchPath: string | undefined;
  readonly searchedPathEntries: readonly string[];
}

const OVERRIDE_ENV_BY_COMMAND: Readonly<Record<string, string>> = {
  claude: "CLAUDE_BIN",
  codex: "CODEX_BIN",
};

/** Console 슬롯의 실행 파일 설정. 구 위치 승계는 기동 시 durable writer가 먼저 마친다. */
export function createAgentCliPathStore(dataDir: string) {
  const filePath = path.join(dataDir, "agent-cli-paths.json");
  const store = createDurableJsonStore<AgentCliPathsData>({
    filePath,
    lockDir: `${filePath}.lock`,
    sensitivity: "sensitive",
    sanitize: normalizeAgentCliPaths,
  });
  return {
    read: async (): Promise<AgentCliPathsData> => store.load(),
  };
}

export function normalizeAgentCliPaths(value: unknown): AgentCliPathsData {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.paths)) {
    return { version: 1, paths: {} };
  }
  const paths: Record<string, string> = {};
  for (const command of STORED_AGENT_CLI_COMMANDS) {
    const candidate = value.paths[command];
    if (typeof candidate === "string" && candidate.length > 0) paths[command] = candidate;
  }
  return { version: 1, paths };
}

// 감지와 런치가 공유하는 되돌리기 어려운 우선순위 계약이다:
// env override → 사용자 지정 경로 → PATH 탐색 → Claude 공식 설치 경로.
// 명시한 env나 사용자 경로가 유효하지 않으면 다른 실행 파일로 대체하지 않는다.
export function resolveAgentCliBinary(options: {
  readonly cliCommand: string;
  readonly env: NodeJS.ProcessEnv;
  readonly userPaths: Readonly<Record<string, string>>;
  readonly platform?: NodeJS.Platform;
}): AgentCliBinaryResolution {
  const platform = options.platform ?? process.platform;
  const envName = OVERRIDE_ENV_BY_COMMAND[options.cliCommand];
  const envOverride = envName ? options.env[envName]?.trim() : undefined;
  if (envOverride) {
    const searchedPathEntries = path.isAbsolute(envOverride) ? [] : readPathEntries(options.env, platform);
    const resolved = resolveBinarySafely(envOverride, options.env, platform);
    if (!resolved) {
      return { resolved: undefined, source: "env", error: "path_not_found", launchPath: envOverride, searchedPathEntries };
    }
    const error = validateResolvedFile(resolved, platform);
    return { resolved: error ? undefined : resolved, source: "env", error, launchPath: envOverride, searchedPathEntries };
  }

  const userPath = options.userPaths[options.cliCommand];
  if (userPath) {
    const checked = resolveConfiguredPath(userPath, options.env, platform);
    return { ...checked, source: "user", launchPath: userPath, searchedPathEntries: [] };
  }

  const searchedPathEntries = readPathEntries(options.env, platform);
  let resolved = resolveBinarySafely(options.cliCommand, options.env, platform);
  let source: "path" | "fallback" = "path";
  if (!resolved && options.cliCommand === "claude") {
    // 설치 전에 시작된 Console의 PATH에는 네이티브 설치 디렉터리가 없을 수 있다.
    const windows = platform === "win32";
    const home = windows ? options.env.USERPROFILE : options.env.HOME;
    const paths = windows ? path.win32 : path.posix;
    if (home && paths.isAbsolute(home)) {
      const candidate = paths.join(home, ".local", "bin", windows ? "claude.exe" : "claude");
      resolved = resolveBinarySafely(candidate, options.env, platform);
      source = "fallback";
    }
  }
  if (!resolved) return { resolved: undefined, source: null, error: null, launchPath: undefined, searchedPathEntries };
  const error = validateResolvedFile(resolved, platform);
  return {
    resolved: error ? undefined : resolved,
    source: error ? null : source,
    error,
    launchPath: undefined,
    searchedPathEntries,
  };
}

export function agentCliCommandForId(cliId: string | undefined): string | null {
  if (cliId === "claude" || cliId === "claude-gateway" || cliId === "claude-native") return "claude";
  return null;
}

function resolveConfiguredPath(
  executablePath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Pick<AgentCliBinaryResolution, "resolved" | "error"> {
  if (executablePath.includes("\0") || executablePath.startsWith("~") || !path.isAbsolute(executablePath)) {
    return { resolved: undefined, error: "path_not_absolute" };
  }
  let stats: fs.Stats;
  try {
    stats = fs.statSync(executablePath);
  } catch {
    return { resolved: undefined, error: "path_not_found" };
  }
  if (!stats.isFile()) return { resolved: undefined, error: "path_not_file" };
  if (platform !== "win32") {
    try {
      fs.accessSync(executablePath, fs.constants.X_OK);
    } catch {
      return { resolved: undefined, error: "path_not_executable" };
    }
  }
  const resolved = resolveBinarySafely(executablePath, env, platform);
  return resolved
    ? { resolved, error: null }
    : { resolved: undefined, error: "path_not_executable" };
}

// resolvePathBinary는 미해석을 undefined로 돌려주지만, `%`·`^`가 든 Windows shim 경로는 cmd.exe 확장
// 위험 때문에 예외를 던진다. 그 예외가 라우트까지 올라가면 설정 UI가 기대하는 구조화된 400 대신 500이
// 되고, 감지 경로에서는 섹션 전체가 실패한다. 여기서 미해석과 같은 의미로 접는다.
function resolveBinarySafely(command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): ResolvedBinary | undefined {
  try {
    return resolvePathBinary(command, env, { platform });
  } catch {
    return undefined;
  }
}

function validateResolvedFile(resolved: ResolvedBinary, platform: NodeJS.Platform): Exclude<AgentCliPathError, "probe_failed"> | null {
  // Windows shim은 실행 bin이 cmd.exe이므로 일반 파일 검사는 call 대상 `.cmd`/`.bat`에 적용한다.
  const resolvedPath = platform === "win32" && resolved.prefixArgs[3] === "call"
    ? resolved.prefixArgs[4]?.trim() ?? resolved.bin
    : resolved.bin;
  try {
    const stats = fs.statSync(resolvedPath);
    if (!stats.isFile()) return "path_not_file";
    if (platform !== "win32") fs.accessSync(resolvedPath, fs.constants.X_OK);
    return null;
  } catch (error) {
    if (isNodeError(error) && error.code === "EACCES") return "path_not_executable";
    return "path_not_found";
  }
}

function readPathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): readonly string[] {
  const value = platform === "win32" ? env.Path ?? env.PATH ?? "" : env.PATH ?? "";
  const separator = platform === "win32" ? ";" : path.delimiter;
  return value.split(separator).filter((entry) => entry.length > 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
