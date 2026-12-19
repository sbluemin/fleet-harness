export const CLI_RUNTIME_IDS = ["claude", "codex", "antigravity"] as const;
export type CliRuntimeId = typeof CLI_RUNTIME_IDS[number];
export type CliRuntimeCommand = "claude" | "codex" | "agy";
export type CliRuntimeStatus = "installed" | "update_available" | "unsupported" | "missing";
export type CliRuntimeSource = "env" | "user" | "path" | "fallback" | null;
export type CliRuntimeActionKind = "install" | "update";
export type CliRuntimeActionPhase = "idle" | "starting" | "downloading" | "installing" | "verifying" | "done" | "error";
export type CliRuntimeErrorCode =
  | "local_only" | "busy" | "missing" | "unsupported_platform" | "network_error" | "permission_denied"
  | "timeout" | "install_failed" | "update_failed" | "package_manager_managed" | "verification_failed";

export const CLI_RUNTIMES_CHANGED_CHANNEL = "models:cli-runtimes:changed";

export type CliRuntimeActionState =
  | { readonly phase: "idle"; readonly kind: null; readonly errorCode?: never }
  | { readonly phase: Exclude<CliRuntimeActionPhase, "idle" | "error">; readonly kind: CliRuntimeActionKind; readonly errorCode?: never }
  | { readonly phase: "error"; readonly kind: CliRuntimeActionKind; readonly errorCode: CliRuntimeErrorCode };

/** Display only. Never interpolate local paths, process output or request fields into these commands. */
export const CLI_RUNTIME_MANUAL_COMMANDS = {
  posix: {
    claude: { install: "curl -fsSL https://claude.ai/install.sh | bash", update: "claude update" },
    codex: {
      install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
      update: "codex update",
      altInstall: "npm install -g @openai/codex",
    },
    antigravity: { install: "curl -fsSL https://antigravity.google/cli/install.sh | bash", update: "agy update" },
  },
  win32: {
    claude: {
      install: "irm https://claude.ai/install.ps1 | iex",
      update: "claude update",
      altInstall: "curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd",
    },
    codex: {
      install: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
      update: "codex update",
      altInstall: "npm install -g @openai/codex",
    },
    antigravity: {
      install: "irm https://antigravity.google/cli/install.ps1 | iex",
      update: "agy update",
      altInstall: "curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd",
    },
  },
} as const;

type ManualCommandsByPlatform = typeof CLI_RUNTIME_MANUAL_COMMANDS;
type ManualCommands = ManualCommandsByPlatform[keyof ManualCommandsByPlatform][CliRuntimeId];
export interface CliRuntimeManualCommands {
  readonly install: ManualCommands["install"];
  readonly update: ManualCommands["update"];
  readonly altInstall?: Extract<ManualCommands, { altInstall: string }>["altInstall"];
}

/** Only the numeric version component crosses the boundary, never the CLI banner or a release response. */
export type CliRuntimeVersion = `${number}.${number}.${number}`;

export function isCliRuntimeVersion(value: unknown): value is CliRuntimeVersion {
  return typeof value === "string" && /^\d+\.\d+\.\d+$/.test(value);
}

export interface CliRuntimeItemDto {
  readonly id: CliRuntimeId;
  readonly command: CliRuntimeCommand;
  readonly status: CliRuntimeStatus;
  readonly source: CliRuntimeSource;
  readonly installedVersion: CliRuntimeVersion | null;
  readonly latestVersion: CliRuntimeVersion | null;
  readonly action: CliRuntimeActionState;
  readonly manualCommands: CliRuntimeManualCommands | null;
}

export interface CliRuntimesSnapshotDto {
  readonly platform: "darwin" | "linux" | "win32" | "other";
  readonly canManage: boolean;
  /** Unix time in milliseconds. */
  readonly checkedAt: number;
  readonly runtimes: readonly CliRuntimeItemDto[];
}

export function isCliRuntimeId(value: unknown): value is CliRuntimeId {
  return CLI_RUNTIME_IDS.some((id) => id === value);
}

export interface CliRuntimeActionBody {
  readonly id: CliRuntimeId;
  readonly action: CliRuntimeActionKind;
}

export function parseCliRuntimeActionBody(body: unknown): CliRuntimeActionBody | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== 2 || !keys.includes("id") || !keys.includes("action")) return null;
  const { id, action } = body as Record<string, unknown>;
  if (!isCliRuntimeId(id) || (action !== "install" && action !== "update")) return null;
  return { id, action };
}
