import type * as http from "node:http";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import type { ComputerUseService } from "./computer-use.js";
import { COMPUTER_USE_PERMISSION_REQUEST_PATH, COMPUTER_USE_STOP_OPERATOR_PATH } from "@fleet-console/protocol/features/computer-use/shared/status";
interface ComputerUseRouteDeps {
  readonly computerUse: ComputerUseService;
  readonly readJsonBody: (req: http.IncomingMessage, maxBytes: number) => Promise<unknown>;
  readonly isLoopbackListener: (req: http.IncomingMessage) => boolean;
  readonly isExactConsoleOrigin: (req: http.IncomingMessage) => boolean;
  readonly canRemoteStopOperator?: (req: http.IncomingMessage) => boolean;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}
export function createComputerUseRouter(deps: ComputerUseRouteDeps): RouteHandler {
  const { computerUse, isLoopbackListener, isExactConsoleOrigin, canRemoteStopOperator, writeJson } = deps;
  return async ({ req, res, pathname }) => {
    const isStopOperator = req.method === "POST" && pathname === COMPUTER_USE_STOP_OPERATOR_PATH;
    if (!isLoopbackListener(req) && !(isStopOperator && canRemoteStopOperator?.(req) === true)) {
      writeJson(res, 404, { error: "not_found" });
      return true;
    }
    if (req.method === "GET" && pathname === "/api/v1/computer-use") {
      writeJson(res, 200, await computerUse.readStatus());
      return true;
    }
    if (!isExactConsoleOrigin(req)) { writeJson(res, 403, { error: "unauthorized" }); return true; }
    if (req.method === "POST" && pathname === COMPUTER_USE_PERMISSION_REQUEST_PATH) {
      let outcome: Awaited<ReturnType<ComputerUseService["requestPermissions"]>>;
      try { outcome = await computerUse.requestPermissions(); }
      catch { writeJson(res, 503, { error: "permission_request_failed" }); return true; }
      if (!outcome) writeJson(res, 409, { error: "permission_request_unavailable" });
      else writeJson(res, "opened" in outcome && !outcome.opened ? 503 : 200, outcome);
      return true;
    }
    if (isStopOperator) {
      const body = await deps.readJsonBody(req, 512);
      if (!body || typeof body !== "object" || !("id" in body) || typeof body.id !== "string" || !/^[\w-]{1,128}$/u.test(body.id) || Object.keys(body).length !== 1) {
        writeJson(res, 400, { error: "invalid_request" }); return true;
      }
      if (!await computerUse.stopOperator(body.id)) { writeJson(res, 404, { error: "operator_not_found" }); return true; }
      writeJson(res, 200, { ok: true }); return true;
    }
    if (req.method === "POST" && pathname === "/api/v1/computer-use/stop") {
      await computerUse.stop();
      writeJson(res, 200, await computerUse.readStatus());
      return true;
    }
    writeJson(res, 404, { error: "not_found" });
    return true;
  };
}
