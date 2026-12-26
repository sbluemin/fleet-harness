import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { isUpdateId } from "@fleet-console/protocol/features/updates/shared/contract";
import {
  UPDATE_MANAGER_FAILURES, UPDATE_MANAGER_LEASE_HEADER, UPDATE_MANAGER_PATH, UPDATE_MANAGER_RENEW_MS,
  type UpdateManagerFailure, type UpdateManagerOffer,
} from "@fleet-console/protocol/features/updates/shared/manager";
import type { UpdateCoordinator } from "./update-coordinator.js";

interface ManagerDeps {
  coordinator(): UpdateCoordinator;
  isLoopbackListener(req: IncomingMessage): boolean;
  managerGate(req: IncomingMessage): "ok" | "missing" | "forbidden";
  readJsonBody<T>(req: IncomingMessage, maxBytes: number): Promise<T | null>;
  writeJson(res: ServerResponse, code: number, data: unknown): void;
  withSecurityHeaders(headers: Record<string, string>): OutgoingHttpHeaders;
}
export function createUpdateManagerRoutes(deps: ManagerDeps) {
  return async ({ req, res, pathname }: { req: IncomingMessage; res: ServerResponse; pathname: string }) => {
    if (!pathname.startsWith(`${UPDATE_MANAGER_PATH}/`)) return false;
    const respond = (status: number, body: unknown) => { if (!res.destroyed) deps.writeJson(res, status, body); return true; };
    const reject = () => respond(409, { error: "target_changed" });
    const invalid = () => respond(400, { error: "invalid_request" });
    const missing = () => respond(404, { error: "not_found" });
    if (!deps.isLoopbackListener(req)) return missing();
    const gate = deps.managerGate(req);
    if (req.headers.origin !== undefined || gate === "forbidden") return respond(403, { error: "forbidden" });
    if (gate !== "ok") return respond(401, { error: "unauthorized" });
    const action = pathname.slice(UPDATE_MANAGER_PATH.length + 1);
    if (!["lease", "events", "claim", "progress", "result"].includes(action)) return missing();
    if (req.method !== (action === "events" ? "GET" : "POST") && !(action === "lease" && req.method === "DELETE")) return respond(405, { error: "method_not_allowed" });
    const coordinator = deps.coordinator();
    res.setHeader("Cache-Control", "no-store");
    if (action === "events") {
      const id = req.headers[UPDATE_MANAGER_LEASE_HEADER];
      if (!isUpdateId(id)) return invalid();
      const stream = {
        send(kind: string, data: UpdateManagerOffer | null) {
          if (!res.headersSent) res.writeHead(200, deps.withSecurityHeaders({ "Content-Type": "text/event-stream", "Cache-Control": "no-store" }));
          if (!res.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`)) res.destroy();
        },
        close: () => res.end(),
      };
      if (!coordinator.subscribe(id, stream)) return reject();
      const heartbeat = setInterval(() => {
        if (!coordinator.valid(id) || deps.managerGate(req) !== "ok" || !res.write(": alive\n\n")) res.destroy();
      }, UPDATE_MANAGER_RENEW_MS).unref();
      res.once("close", () => { clearInterval(heartbeat); coordinator.lostStream(stream); });
      return true;
    }
    const body = await deps.readJsonBody<Record<string, unknown>>(req, 4096);
    if (!body || typeof body !== "object" || Array.isArray(body)) return invalid();
    if (res.destroyed || deps.managerGate(req) !== "ok") return reject();
    const only = (...keys: string[]) => Object.keys(body).every((key) => keys.includes(key));
    const { leaseId, role, instanceId, generation, operationId, claimId, seq, step, reason } = body;
    if (action === "lease") {
      if (req.method === "DELETE") return only("leaseId") && isUpdateId(leaseId) && coordinator.release(leaseId) ? respond(200, { ok: true }) : reject();
      if (!only("v", "role", "instanceId", "leaseId") || body.v !== 1 || role !== "wsl" && role !== "home" && role !== "ssh" || !isUpdateId(instanceId)
        || leaseId !== undefined && !isUpdateId(leaseId)) return invalid();
      const lease = coordinator.register(role, instanceId, leaseId);
      return lease ? respond(200, lease) : reject();
    }
    if (!isUpdateId(leaseId) || !isUpdateId(generation) || !isUpdateId(operationId) || !isUpdateId(claimId)) return invalid();
    const binding = { leaseId, generation, operationId, claimId };
    const keys = Object.keys(binding);
    if (action === "claim") {
      if (!only(...keys)) return invalid();
      const claim = coordinator.claim(binding);
      if (!claim) return reject();
      const lost = () => coordinator.lostClaim(operationId);
      res.once("close", lost);
      const committed = await claim;
      res.off("close", lost);
      return committed && coordinator.valid(leaseId) ? respond(200, { decision: "commit", generation, operationId }) : reject();
    }
    if (action === "progress") {
      if (!only(...keys, "seq", "step") || typeof seq !== "number" || !Number.isSafeInteger(seq) || step !== "downloading" && step !== "stopping") return invalid();
      return coordinator.advance({ ...binding, seq, step }) ? respond(200, { ok: true, generation, operationId, seq }) : reject();
    }
    if (step !== "failed" && step !== "completed" || !only(...keys, "step", "reason") || (step === "completed" ? reason !== undefined : step !== "failed" || !UPDATE_MANAGER_FAILURES.includes(reason as UpdateManagerFailure))) return invalid();
    return coordinator.result({ ...binding, step, reason: reason as UpdateManagerFailure | undefined }) ? respond(200, { ok: true }) : reject();
  };
}
