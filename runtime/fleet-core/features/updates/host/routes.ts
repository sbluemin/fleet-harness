import type * as http from "node:http";
import { isUpdateId, parseConsoleUpdateApplyBody, type ConsoleUpdateApplyError, type ConsoleUpdateOperation } from "@fleet-console/protocol/features/updates/shared/contract";
import { createUpdateCoordinator, type UpdateCoordinator } from "./update-coordinator.js";
import type { UpdateInstallation } from "./installation.js";
import { ConsoleReleaseNotesUnavailableError, type ConsoleReleaseNotesService, type ReleaseNotesLocale } from "./release-notes/release-notes.js";
import type { ConsoleUpdateCheckService, ConsoleUpdateStatus } from "./update-check.js";
import { ConsoleUpdateApplyPreflightError, type ConsoleUpdateApplyService, type ConsoleUpdateApplyStartResult } from "./update-apply.js";

interface UpdatesRouteDeps {
  readonly releaseNotes: ConsoleReleaseNotesService;
  readonly updateCheck: ConsoleUpdateCheckService;
  readonly updateApply: ConsoleUpdateApplyService;
  readonly durablePaths: { readonly dir: string };
  readonly release: { readonly packageRoot: string };
  readonly version: string;
  readonly channel: string;
  readonly isExactConsoleOrigin: (req: http.IncomingMessage) => boolean;
  readonly isLoopbackListener: (req: http.IncomingMessage) => boolean;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly readUrl: (req: http.IncomingMessage) => URL;
  readonly currentRuntime: () => { readonly lockHandle: { readonly payload: { readonly token: string; readonly startedAt: number } } | null; readonly activeEndpoint: string | null; readonly activeLockFile: string | null };
  readonly serverId: () => string;
  readonly installation: UpdateInstallation;
  readonly live: (req: http.IncomingMessage) => boolean;
  readonly invalidate: () => void;
  readonly now?: () => number;
  readonly stopAfterAcceptedUpdateApply: () => Promise<void>;
}
export function createUpdatesRoutes(deps: UpdatesRouteDeps) {
  const { releaseNotes, updateCheck, updateApply, durablePaths, release, version, channel, isExactConsoleOrigin, isLoopbackListener, readJsonBody, writeJson, readUrl, currentRuntime, stopAfterAcceptedUpdateApply } = deps;
  let coordinator: UpdateCoordinator | undefined;
  function getCoordinator() {
    return coordinator ??= createUpdateCoordinator({
      dir: durablePaths.dir, version, channel, serverId: deps.serverId(), installation: deps.installation, invalidate: deps.invalidate,
      latest: () => updateCheck.latestRelease?.() ?? null, unavailable: () => updateCheck.unavailable?.() ?? false,
      failure: () => updateApply.getFailure?.() ?? null, now: deps.now,
    });
  }
  function dispose() { coordinator?.dispose(); coordinator = undefined; }
  function updateStatus(req: http.IncomingMessage, status = updateCheck.getStatus()) {
    return getCoordinator().policy(status, !isLoopbackListener(req));
  }
  const check = () => updateCheck.check ? updateCheck.check() : updateCheck.refresh({ force: true });
  async function handleObserverReleaseNotes(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== "GET") {
      writeJson(res, 405, { error: "Method not allowed" });
      return;
    }
    try {
      const searchParams = readUrl(req).searchParams;
      const force = searchParams.get("force") === "true";
      const locale: ReleaseNotesLocale = searchParams.get("locale") === "ko" ? "ko" : "en";
      writeJson(res, 200, await releaseNotes.refresh({ force, locale }));
    } catch (error) {
      if (error instanceof ConsoleReleaseNotesUnavailableError) {
        writeJson(res, 503, { error: "release_notes_unavailable" });
        return;
      }
      throw error;
    }
  }

  function handleUpdateProgress(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== "GET") return writeJson(res, 405, { error: "method_not_allowed" });
    res.setHeader("Cache-Control", "no-store");
    const params = readUrl(req).searchParams;
    const operation = params.getAll("operationId");
    const request = params.getAll("requestId");
    if (operation.length + request.length > 1 || ![...operation, ...request].every(isUpdateId)) return writeJson(res, 400, { error: "invalid_request" });
    const target = getCoordinator();
    const progress = target.progress(operation[0], request[0]);
    if (target.damaged()) return writeJson(res, 503, { error: "console_not_ready" });
    writeJson(res, 200, progress);
  }

  async function handleUpdateCheck(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== "POST") return writeJson(res, 405, { error: "method_not_allowed" });
    if (!isExactConsoleOrigin(req)) return writeJson(res, 401, { error: "unauthorized" });
    let status: ConsoleUpdateStatus;
    try { status = await check(); }
    catch { return writeJson(res, 503, { error: "registry_unreachable" }); }
    writeJson(res, 200, updateStatus(req, status));
  }

  async function handleUpdateApply(req: http.IncomingMessage, res: http.ServerResponse) {
    if (req.method !== "POST") return writeJson(res, 405, { error: "method_not_allowed" });
    if (!isExactConsoleOrigin(req)) return writeJson(res, 401, { error: "unauthorized" });
    const raw = await readJsonBody(req);
    const body = parseConsoleUpdateApplyBody(raw === null && !requestHasBody(req) ? {} : raw);
    if (!body) return writeJson(res, 400, { error: "invalid_update_apply_body" });
    if (channel === "local") return writeJson(res, 403, { error: "local_channel" });
    if (!isLoopbackListener(req) && !body.acknowledgeHostRestart) return writeJson(res, 409, { error: "host_restart_confirmation_required" });
    const target = getCoordinator();
    const reject = (error: ConsoleUpdateApplyError, operation?: ConsoleUpdateOperation, progress?: unknown) => {
      const conflict = ["update_already_in_progress", "update_not_available", "target_changed", "shell_update_required", "manager_busy"].includes(error);
      if (!res.destroyed && !res.headersSent) writeJson(res, conflict ? 409 : 503, { error, ...(operation ? { operation } : {}), ...(progress ? { progress } : {}) });
    };
    if (res.destroyed || !deps.live(req)) return;
    const reservation = target.reserve(body);
    if (reservation.error) return reject(reservation.error, reservation.operation);
    const { operationId, serverId, generation, executor } = reservation.operation;
    const fail = (reason: ConsoleUpdateApplyError) => reject(reason, target.fail(operationId, reason));
    let closed = false;
    const onClose = () => {
      closed = true;
      if (executor === "manager") target.fail(operationId, "handoff_aborted");
    };
    const live = () => !closed && !res.destroyed && deps.live(req) && coordinator === target;
    res.once("close", onClose);
    res.once("error", onClose);
    try {
      let status: ConsoleUpdateStatus;
      try { status = await check(); }
      catch { return fail("registry_unreachable"); }
      if (!live()) { target.fail(operationId, "handoff_aborted"); return; }
      const releaseManifest = updateCheck.latestRelease?.() ?? null;
      const error = target.verify(operationId, releaseManifest);
      if (error || !releaseManifest || !status.updateAvailable || releaseManifest.version !== status.latestVersion) return fail(error ?? "update_not_available");
      const { lockHandle, activeEndpoint, activeLockFile } = currentRuntime();
      if (!lockHandle || !activeEndpoint || !activeLockFile) return fail("console_not_ready");
      let prepared: ConsoleUpdateApplyStartResult | undefined;
      let cancelled: Promise<void>;
      if (executor === "manager") {
        const delegation = target.delegate(operationId);
        if (!delegation) return fail("manager_unavailable");
        const refusal = await delegation.claimed;
        if (refusal) return fail(refusal);
        cancelled = delegation.cancelled;
      } else {
        try {
          prepared = await updateApply.start({
            identity: { operationId, serverId, generation }, currentEndpoint: activeEndpoint, currentLockToken: lockHandle.payload.token,
            currentLockStartedAt: lockHandle.payload.startedAt, currentPackageRoot: release.packageRoot, currentPid: process.pid,
            dataDir: durablePaths.dir, fromVersion: version, lockFile: activeLockFile, release: releaseManifest,
          });
          cancelled = prepared.cancelled;
        } catch (cause) {
          if (cause instanceof ConsoleUpdateApplyPreflightError) {
            const { state, phase, startedAt, fromVersion, targetVersion, reason, failureStage, description } = cause.progress;
            const progress = { state, phase, startedAt, fromVersion, targetVersion, reason, failureStage, description };
            return reject("update_worker_unavailable", target.fail(operationId, progress.reason), progress);
          }
          const message = cause instanceof Error ? cause.message : "";
          return fail(message === "download_failed" || message === "checksum_mismatch" || message === "managed_runtime_update_requires_relaunch" ? message : "update_worker_unavailable");
        }
      }
      // 최초 응답의 finish만 실행 허가가 된다. 합류한 응답이나 close는 허가가 아니다.
      const delivered = await new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
          res.off("finish", finish); res.off("close", abort); res.off("error", abort);
          if (ok) { res.off("close", onClose); res.off("error", onClose); }
          resolve(ok);
        };
        const finish = () => done(!closed && deps.live(req));
        const abort = () => done(false);
        if (!live() || target.damaged() || target.verify(operationId, updateCheck.latestRelease?.() ?? null)) return abort();
        res.once("finish", finish); res.once("close", abort); res.once("error", abort);
        void cancelled.then(abort);
        try { writeJson(res, 202, { status: prepared ? "accepted" : "delegated", operation: target.find(operationId)?.operation }); }
        catch { abort(); }
      });
      if (delivered && prepared) {
        try { await prepared.commit(); void stopAfterAcceptedUpdateApply(); return; }
        catch { /* 취소가 끝나야 다음 작업이 기록할 수 있다. */ }
      } else if (delivered && target.commit(operationId)) return;
      await prepared?.abort();
      target.fail(operationId, prepared ? "handoff-aborted" : "handoff_aborted");
      if (!res.headersSent && !closed && !res.destroyed) reject("target_changed");
    } finally {
      if (executor === "worker") target.workerSettled(operationId);
      res.off("close", onClose); res.off("error", onClose);
    }
  }
  return { handleObserverReleaseNotes, handleUpdateProgress, handleUpdateCheck, handleUpdateApply, getCoordinator, updateStatus, dispose };
}
function requestHasBody(req: http.IncomingMessage): boolean {
  const contentLength = req.headers["content-length"];
  if (typeof contentLength === "string" && contentLength !== "0") return true;
  return req.headers["transfer-encoding"] !== undefined;
}
