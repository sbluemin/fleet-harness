/** Only the managing Desktop exchanges commands with the local extension. */
export const FLEET_CHROME_PATH = "/api/v1/desktop/fleet-chrome";
export const FLEET_CHROME_LIMIT = 8 * 1024 * 1024;

// Older workers dispatch unknown commands as page actions and can replace live control.
export function supportsChromePreview(version: string | null): boolean {
  if (!version || !/^\d+(?:\.\d+){0,3}$/.test(version)) return false;
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return major > 0 || minor > 1 || (minor === 1 && patch >= 2);
}

export interface FleetChromeStatus {
  installed: boolean;
  connected: boolean;
  version: string | null;
  availableVersion: string;
  platform: "darwin" | "win32";
  error: string | null;
  activeGroup: string | null;
}

export interface FleetChromeCommand {
  action: string;
  input: Record<string, unknown>;
  owner: string;
  participant: string;
  /** Host-derived group identity, display name and access policy. Legacy callers group by owner. */
  groupKey?: string;
  groupLabel?: string;
  restrictToGroup?: boolean;
}

export interface FleetChromeResult {
  /** Sampling finished before a tab change. Stop still retrieves the clip. */
  recordingPreserved?: true;
  value?: unknown;
  error?: string;
}

export interface FleetChromeRequest {
  id: string;
  command: FleetChromeCommand;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function isFleetChromeRequest(value: unknown): value is FleetChromeRequest {
  if (!record(value) || typeof value.id !== "string" || !record(value.command)) return false;
  const cmd = value.command;
  return typeof cmd.action === "string" && typeof cmd.owner === "string" && typeof cmd.participant === "string" && record(cmd.input)
    && (cmd.groupKey === undefined || typeof cmd.groupKey === "string" && cmd.groupKey.trim().length > 0 && cmd.groupKey.length <= 256)
    && (cmd.groupLabel === undefined || typeof cmd.groupLabel === "string" && cmd.groupLabel.length <= 256)
    && (cmd.restrictToGroup === undefined || typeof cmd.restrictToGroup === "boolean");
}

export function isFleetChromeStatus(value: unknown): value is FleetChromeStatus {
  return record(value) && typeof value.installed === "boolean" && typeof value.connected === "boolean"
    && (value.platform === "darwin" || value.platform === "win32") && typeof value.availableVersion === "string"
    && [value.version, value.activeGroup, value.error].every((v) => v === null || typeof v === "string" && v.length <= 256);
}
