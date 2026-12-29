import { CONSOLE_DATA_FILES, CONSOLE_FLEET_HOME_DIRECTORIES, type ConsoleDataDirectory, type ConsoleDataFile } from "./console-data.js";

/**
 * Where Consoles before 1.388 kept files that now have an owner's directory. Core moves them once at startup and Desktop
 * recognizes them on a machine that has not started since. Remove this file with core's `data-upgrade.ts` when no
 * supported version writes the old names.
 */
export const RETIRED_CONSOLE_FILES: readonly { readonly from: string; readonly to: ConsoleDataFile }[] = [
  { from: "admiral-send-receipts.json", to: "admiralSendReceipts" },
  { from: "commodore-send-receipts.json", to: "commodoreSendReceipts" },
  { from: "objectives-send-receipts.json", to: "objectivesSendReceipts" },
  { from: "approvals/requests.json", to: "approvals" },
  { from: "avatars.json", to: "avatars" },
  { from: "ai-gateway.json", to: "modelSettings" },
  { from: "auth.json", to: "modelAuth" },
  { from: "ai-gateway/quota-last-good.json", to: "quotaLastGood" },
  { from: "ai-gateway/anthropic-spend.json", to: "anthropicSpend" },
  { from: "antigravity-quota-cache.json", to: "antigravityQuota" },
  { from: "agent-cli-paths.json", to: "cliPaths" },
  { from: "errors.jsonl", to: "failureLog" },
];

/**
 * Whole directories that moved, in the order they move. `settledBy` is the file its owner always writes: where the new
 * directory has it, the new one is in use and wins.
 */
export const RETIRED_CONSOLE_DIRECTORIES: readonly { readonly from: string; readonly to: ConsoleDataDirectory; readonly settledBy: string }[] = [
  { from: "commodore-plugins", to: "plugins", settledBy: "registry.json" },
  { from: "mcp-vault", to: "mcpVault", settledBy: "key" },
];

/** Old names of what stays on the computer that manages the fleet. */
export const RETIRED_FLEET_HOME_FILES: readonly string[] = RETIRED_CONSOLE_FILES
  .filter(({ to }) => CONSOLE_FLEET_HOME_DIRECTORIES.some((directory) => CONSOLE_DATA_FILES[to].startsWith(`${directory}/`)))
  .map(({ from }) => from);
