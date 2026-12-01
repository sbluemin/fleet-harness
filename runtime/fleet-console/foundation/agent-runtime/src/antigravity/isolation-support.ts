import { RuntimeError } from "../canonical/index.js";

/**
 * --gemini-dir isolates the provider settings slot, not discovery from the workspace. We
 * do not have a confirmed way to exclude ambient MCP/settings for the installed release and
 * launch roots before session/new. Explicit scoped MCP binding alone is not that proof.
 * Only tests substitute this module; the production port has no override.
 */
export function requireAgyIsolationSupport(): void {
  throw new RuntimeError("policy-unavailable", "Antigravity ACP cannot verify that workspace settings and ambient MCP are excluded.");
}
