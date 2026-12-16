export {
  startStdioProcess as startAgyProcess,
  type StdioProcess as AgyProcess,
  type StdioProcessSpawner as AgyProcessSpawner,
  type StdioProcessSpawnRequest as AgyProcessSpawnRequest,
  type StdioSpawnedProcess as AgySpawnedProcess,
} from "../stdio/process.js";


/** Environment variable recognized by official `agy` to suppress background self-update spawns. */
export const AGY_DISABLE_AUTO_UPDATE_ENV = "AGY_CLI_DISABLE_AUTO_UPDATE";

/**
 * Returns a child environment with `AGY_CLI_DISABLE_AUTO_UPDATE=true`. On Windows environment keys
 * are case-insensitive, so any differently cased entry is cleared before setting the canonical key.
 */
export function withAgyAutoUpdateDisabled(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === AGY_DISABLE_AUTO_UPDATE_ENV) continue;
    next[key] = value;
  }
  next[AGY_DISABLE_AUTO_UPDATE_ENV] = "true";
  return next;
}
