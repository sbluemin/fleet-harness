/**
 * The oldest agy Fleet runs, for sessions and for quota reads alike.
 * - From 1.5.27 agy defers the client MCP tools it is handed and reaches them through its own `call_mcp_tool`, so Fleet
 *   hands its tools over like any other MCP server instead of wrapping them in a lazy-loading proxy. Older agy drops tools
 *   from a large tool list.
 * - From 1.5.28 agy has `agy usage --json` and `agy login --status`, which the quota reader relies on, and omits a quota
 *   bucket's `remaining_fraction` when it does not know it.
 */
export const AGY_MIN_VERSION = "1.5.28";

export interface AgySemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const SEMVER = /\b(\d+)\.(\d+)\.(\d+)\b/;

/** The first `x.y.z` in `text`, or null. */
export function parseAgyVersion(text: string): AgySemver | null {
  const match = SEMVER.exec(text);
  if (!match) return null;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  return { major, minor, patch };
}

const MIN = parseAgyVersion(AGY_MIN_VERSION)!;

/** Whether `version` is at least `AGY_MIN_VERSION`. */
export function isSupportedAgyVersion(version: AgySemver): boolean {
  if (version.major !== MIN.major) return version.major > MIN.major;
  if (version.minor !== MIN.minor) return version.minor > MIN.minor;
  return version.patch >= MIN.patch;
}
