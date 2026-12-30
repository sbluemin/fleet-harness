import type http from "node:http";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { CONSOLE_USE_RESULT_PATH, CONSOLE_USE_STOP_PATH, CONSOLE_USE_WINDOW_FRAME } from "@fleet-console/protocol/features/console-use/shared/contract";
import type { ConsoleUseControl } from "./control.js";

export const CONSOLE_USE_API_CATALOG: readonly ApiCatalogEntry[] = [
  { method: "POST", path: CONSOLE_USE_RESULT_PATH, summary: "Answer a Console Use run with the steps done and the current view. Only the window that was asked knows the run id.", category: "Console Use", gate: "origin-write", transport: "http" },
  { method: "POST", path: CONSOLE_USE_STOP_PATH, summary: "Stop the agent that is using the Console. It is refused until its turn ends.", category: "Console Use", gate: "origin-write", transport: "http" },
];

const RESULT_BYTES = 2 * 1024 * 1024;

export function createConsoleUseRouter(deps: {
  readonly control: Pick<ConsoleUseControl, "settle" | "stop">;
  /** The Console's own page on the loopback listener. */
  readonly isAuthorized: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage, maxBytes?: number) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}): RouteHandler {
  return async ({ req, res, pathname }) => {
    if (pathname !== CONSOLE_USE_RESULT_PATH && pathname !== CONSOLE_USE_STOP_PATH) return false;
    if (req.method !== "POST") { deps.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!deps.isAuthorized(req)) { deps.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const body = await deps.readJsonBody<Record<string, unknown>>(req, RESULT_BYTES);
    const done = pathname === CONSOLE_USE_RESULT_PATH
      ? typeof body?.id === "string" && deps.control.settle(body.id, body.outcome)
      : typeof body?.control === "string" && deps.control.stop(body.control);
    deps.writeJson(res, done ? 200 : 409, done ? { ok: true } : { error: "console_use_not_waiting" });
    return true;
  };
}

/** The frame a Console window reports itself with. Null for every other message on the event socket. */
export function readConsoleWindowFrame(raw: unknown): { readonly data: unknown } | null {
  const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : typeof raw === "string" ? raw : null;
  if (!text?.includes(CONSOLE_USE_WINDOW_FRAME)) return null;
  try {
    const frame = JSON.parse(text) as { readonly event?: unknown; readonly data?: unknown } | null;
    return frame?.event === CONSOLE_USE_WINDOW_FRAME ? { data: frame.data } : null;
  } catch { return null; }
}
