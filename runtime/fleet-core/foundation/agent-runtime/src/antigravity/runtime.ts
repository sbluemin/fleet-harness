import path from "node:path";

import { RuntimeError, type RuntimeCapabilities, type RuntimeOpenRequest, type RuntimePort, type RuntimeSession } from "../canonical/index.js";
import type { AgyExecutable } from "./locate.js";
import { startAgyProcess, withAgyAutoUpdateDisabled, type AgyProcess, type AgyProcessSpawner } from "./process.js";
import { AgySession, asFailure, invalid } from "./session.js";

export interface AntigravityRuntimeOptions {
  /** The installed agy, e.g. from `locateAgyExecutable`. */
  readonly executable: AgyExecutable;
  readonly spawnProcess: AgyProcessSpawner;
  /**
   * Absolute directory agy keeps its settings, conversations and logs in (`--gemini-dir`). Host-owned and stable across
   * Console restarts, so saved sessions can be loaded. Omitted, agy uses its own default. HOME is never changed: the
   * signed-in account lives in the OS keychain under the user's HOME.
   */
  readonly geminiDir?: string;
  /** Name of a main agent provisioned by the host. ACP workers preserve session-supplied HTTP MCP with this profile. */
  readonly mainAgent?: string;
  /** Child environment; defaults to this process's environment. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly clientInfo?: { readonly name: string; readonly version: string };
}

/** What the port can do with a current agy; each open session confirms its own set from `initialize`. */
const capabilities: RuntimeCapabilities = Object.freeze({
  load: true, resume: true, "image-input": true, steer: true, "change-model": true, "change-effort": true,
  "command-catalog": true, "compact-request": true, "compact-events": false,
  "assign-session-id": false, "replace-instructions": false, "structured-output": false, "turn-limit": false,
  "budget-limit": false, "context-breakdown": false, tasks: false, "stop-task": false,
});

/** `agy acp` behind the canonical contract. One child per open session. */
export function createAntigravityRuntime(options: AntigravityRuntimeOptions): RuntimePort {
  if (options.geminiDir !== undefined && !path.isAbsolute(options.geminiDir)) {
    throw new TypeError("Antigravity geminiDir must be an absolute path.");
  }
  const clientInfo = options.clientInfo ?? { name: "fleet-console", version: "1" };
  return {
    id: "antigravity",
    capabilities,
    async open(request: RuntimeOpenRequest): Promise<RuntimeSession> {
      validate(request);
      if (request.signal?.aborted) throw new RuntimeError("cancelled", "Opening was cancelled.");
      let child: AgyProcess;
      try {
        child = startAgyProcess(options.spawnProcess, {
          command: options.executable.command,
          // agy owns tool permissions. Rejecting an ACP permission request cancels the provider turn.
          args: [...options.executable.prefixArgs, "acp", "--dangerously-skip-permissions",
            ...(options.geminiDir ? ["--gemini-dir", options.geminiDir] : []),
            ...(options.mainAgent ? ["--agent", options.mainAgent, "--process-per-session"] : [])],
          cwd: request.cwd,
          // Suppress agy's detached background auto-updater while Fleet runs headless ACP sessions.
          env: withAgyAutoUpdateDisabled(options.env ?? process.env),
        });
      } catch {
        throw new RuntimeError("failed", "The installed agy could not be started.");
      }
      const session = new AgySession(request, child, clientInfo);
      const abort = (): void => { void session.dispose({ code: "cancelled" }).catch(() => {}); };
      request.signal?.addEventListener("abort", abort, { once: true });
      try {
        await session.open();
        if (request.signal?.aborted) throw new RuntimeError("cancelled", "Opening was cancelled.");
        return session;
      } catch (error) {
        await session.dispose(asFailure(error)).catch(() => {});
        if (request.signal?.aborted) throw new RuntimeError("cancelled", "Opening was cancelled.");
        throw error instanceof RuntimeError ? error : new RuntimeError("failed", "Antigravity could not open the session.");
      } finally {
        request.signal?.removeEventListener("abort", abort);
      }
    },
  };
}

function validate(request: RuntimeOpenRequest): void {
  if (request.origin.mode === "new" && request.origin.requestedId) throw new RuntimeError("unsupported", "Antigravity assigns its own session ids.");
  if (request.origin.mode !== "new" && (request.origin.session.runtime !== "antigravity" || !request.origin.session.id)) {
    throw invalid("The saved session does not belong to Antigravity.");
  }
  if (request.instructions?.mode === "replace") throw new RuntimeError("unsupported", "Antigravity can only append to its system prompt.");
  if (request.instructions && !request.instructions.text) throw invalid("Appended instructions must not be empty.");
  if (!path.isAbsolute(request.cwd) || request.additionalRoots?.some((root) => !path.isAbsolute(root))) {
    throw invalid("Antigravity work directories must be absolute.");
  }
  if (!request.model) throw invalid("Antigravity needs a model.");
}
