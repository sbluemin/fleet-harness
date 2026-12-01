import { RuntimeError } from "../canonical/index.js";

/**
 * agy 1.5.20 honored explicit PreToolUse deny in prior measurements. Neither those measurements
 * nor https://antigravity.google/docs/hooks prove that skipped, failed or timed-out hooks block
 * tools, or that workspace discovery cannot start ambient MCP before the guard. Keep new
 * sessions unavailable until those are established for the installed release and launch roots.
 * Only tests substitute this module; the production port has no override.
 */
export function requireAgyPolicySupport(): void {
  throw new RuntimeError("policy-unavailable", "Antigravity ACP cannot yet verify mandatory PreToolUse enforcement and isolation from workspace MCP settings.");
}
