/**
 * Where a Console keeps its data, relative to its data directory. This table is the only place that decides it: core turns
 * it into paths and Desktop reads it when it moves a Console to its fleet's directory.
 *
 * Data with one owner lives in that owner's directory. Data several owners share stays at the top.
 */
export const CONSOLE_DATA_DIRECTORIES = {
  admiral: "admiral",
  agentRuntime: "agent-runtime",
  commodore: "commodore",
  fleetChrome: "fleet-chrome",
  logs: "logs",
  models: "models",
  /** Plugins the Admiral and every Commodore share, with the MCP logins they use. */
  plugins: "plugins",
  mcpVault: "plugins/mcp-vault",
  remote: "remote",
  taskforce: "taskforce",
  /** Rooms this machine handed to the fleet's home Console, and rooms that Console is still receiving. */
  taskforceMoved: "taskforce/moved",
  taskforceIncoming: "taskforce/incoming",
  theWorld: "the-world",
} as const;

export const CONSOLE_DATA_FILES = {
  admiralSendReceipts: "admiral/send-receipts.json",
  cliPaths: "agent-runtime/cli-paths.json",
  approvals: "commodore/approvals.json",
  avatars: "commodore/avatars.json",
  commodoreSendReceipts: "commodore/send-receipts.json",
  objectivesSendReceipts: "commodore/objectives-send-receipts.json",
  taskforceFleet: "taskforce/fleet.json",
  failureLog: "logs/errors.jsonl",
  /** What the managing Desktop lets this machine use of the home computer. Absent on the home computer itself. */
  homeUse: "home-use.json",
  modelSettings: "models/settings.json",
  modelAuth: "models/auth.json",
  quotaLastGood: "models/quota/last-good.json",
  anthropicSpend: "models/quota/anthropic-spend.json",
  antigravityQuota: "models/quota/antigravity.json",
  settings: "settings.json",
  workbench: "workbench.json",
  worldAlbum: "the-world/album.json",
  /** The Console's own sidebar as it was before it joined the fleet's. Written once and never read, for a return to an older version. */
  workbenchOldSidebar: "workbench.old-sidebar.json",
  lock: "console.lock",
  /** Names the fleet, so it is not a setting. */
  serverId: "server-id",
  updateOperation: "update-operation.json",
  updateProgress: "update-progress.json",
} as const;

/** The image id is issued by the album, never a path supplied by the viewer. */
export function worldPhotoFile(id: string): string {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("invalid_world_photo_id");
  return `${CONSOLE_DATA_DIRECTORIES.theWorld}/photo-${id}.json`;
}

export type ConsoleDataDirectory = keyof typeof CONSOLE_DATA_DIRECTORIES;
export type ConsoleDataFile = keyof typeof CONSOLE_DATA_FILES;

/** What a fleet has once. It stays on the computer that manages the fleet when another machine's Console moves. */
export const CONSOLE_FLEET_HOME_DIRECTORIES: readonly string[] = [
  CONSOLE_DATA_DIRECTORIES.admiral,
  CONSOLE_DATA_DIRECTORIES.theWorld,
  CONSOLE_DATA_DIRECTORIES.remote,
  CONSOLE_DATA_DIRECTORIES.fleetChrome,
];
