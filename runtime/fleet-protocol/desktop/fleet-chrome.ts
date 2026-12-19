/** Only the managing Desktop exchanges commands with the local extension. */
export const FLEET_CHROME_PATH = "/api/v1/desktop/fleet-chrome";
export const FLEET_CHROME_LIMIT = 8 * 1024 * 1024;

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
}

export interface FleetChromeResult {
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
  return typeof cmd.action === "string" && typeof cmd.owner === "string" && typeof cmd.participant === "string" && record(cmd.input);
}

export function isFleetChromeStatus(value: unknown): value is FleetChromeStatus {
  return record(value) && typeof value.installed === "boolean" && typeof value.connected === "boolean"
    && (value.platform === "darwin" || value.platform === "win32") && typeof value.availableVersion === "string"
    && [value.version, value.activeGroup, value.error].every((v) => v === null || typeof v === "string" && v.length <= 256);
}
