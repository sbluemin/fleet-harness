import type { IncomingMessage } from "node:http";
import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import {
  CLI_RUNTIME_IDS, CLI_RUNTIME_MANUAL_COMMANDS, CLI_RUNTIMES_CHANGED_CHANNEL, parseCliRuntimeActionBody,
  type CliRuntimeActionBody, type CliRuntimeActionState, type CliRuntimeId, type CliRuntimeItemDto,
  type CliRuntimesSnapshotDto, type CliRuntimeVersion,
} from "@fleet-console/protocol/features/models/shared/cli-runtimes";
import { isVersionGreater } from "../../updates/runtime/version-check.js";
import { commands, createCliRuntimeCommands, missing, type CliRuntimeCommandDeps, type CliRuntimeExecutable, type Detection } from "./cli-runtime-commands.js";
import { createCliVersionLookup } from "./cli-runtime-versions.js";

interface CliRuntimeDeps extends CliRuntimeCommandDeps {
  readonly basePath: string;
  readonly arch: string;
  readonly request: typeof fetch;
  readonly http: Pick<HttpPort, "readJsonBody" | "writeJson">;
  readonly security: Pick<HttpSecurityPort, "isTerminalAuthorized">;
  readonly events: Pick<EventPort, "publish">;
  readonly isLocalCliRequest: (req: IncomingMessage) => boolean;
  readonly onRuntimesChanged: (id: CliRuntimeId) => void;
}

export function createCliRuntimeRoutes(deps: CliRuntimeDeps) {
  const platform = deps.platform === "darwin" || deps.platform === "linux" || deps.platform === "win32" ? deps.platform : "other";
  const lifetime = new AbortController();
  const cli = createCliRuntimeCommands(deps, lifetime.signal);
  const latest = createCliVersionLookup(platform, deps.arch, lifetime.signal, deps.request);
  const actions = new Map<CliRuntimeId, CliRuntimeActionState>();
  const local = new Map<CliRuntimeId, Detection>();
  const versions = new Map<CliRuntimeId, CliRuntimeVersion | null>();
  const readings = new Map<CliRuntimeId, Promise<Detection>>();
  const busy = new Set<CliRuntimeId>();

  function transition(id: CliRuntimeId, state: CliRuntimeActionState) {
    if (lifetime.signal.aborted) return;
    actions.set(id, state);
    deps.events.publish(CLI_RUNTIMES_CHANGED_CHANNEL, {});
  }

  function snapshot(canManage: boolean): CliRuntimesSnapshotDto {
    const runtimes = CLI_RUNTIME_IDS.map((id): CliRuntimeItemDto => {
      const { status, source, installedVersion } = local.get(id) ?? missing;
      const latestVersion = versions.get(id) ?? null;
      const newer = status === "installed" && installedVersion && latestVersion && isVersionGreater(latestVersion, installedVersion);
      return {
        id, command: commands[id], status: newer ? "update_available" : status, source, installedVersion, latestVersion,
        action: actions.get(id) ?? { phase: "idle", kind: null },
        manualCommands: platform === "other" ? null : CLI_RUNTIME_MANUAL_COMMANDS[platform === "win32" ? "win32" : "posix"][id],
      };
    });
    return { platform, canManage, checkedAt: Date.now(), runtimes };
  }

  async function read(id: CliRuntimeId, refresh: boolean) {
    // Do not probe a binary being replaced, or let an earlier read overwrite verification.
    if (busy.has(id)) return;
    const before = actions.get(id);
    let reading = readings.get(id);
    if (!reading) {
      reading = cli.detect(id).catch(() => missing).finally(() => readings.delete(id));
      readings.set(id, reading);
    }
    const [detection, version] = await Promise.all([reading, latest(id, refresh)]);
    if (before !== actions.get(id)) return;
    local.set(id, detection);
    versions.set(id, version);
  }

  async function perform({ id, action: kind }: CliRuntimeActionBody, exe: CliRuntimeExecutable | undefined) {
    try {
      if (lifetime.signal.aborted) return;
      transition(id, { kind, phase: "downloading" });
      // The official one-shot installers own both steps. Silent installers may only signal completion.
      const installing = () => {
        if (actions.get(id)?.phase === "downloading") transition(id, { kind, phase: "installing" });
      };
      const errorCode = await cli.execute(id, kind, exe, installing);
      if (lifetime.signal.aborted) return;
      installing();
      if (errorCode) {
        transition(id, { kind, phase: "error", errorCode });
        return;
      }
      transition(id, { kind, phase: "verifying" });
      const detection = await cli.detect(id).catch(() => missing);
      if (lifetime.signal.aborted) return;
      local.set(id, detection);
      if (detection.status !== "installed") {
        transition(id, { kind, phase: "error", errorCode: "verification_failed" });
        return;
      }
      transition(id, { kind, phase: "done" });
      deps.onRuntimesChanged(id);
    } catch {
      if (actions.get(id)?.phase !== "done") {
        transition(id, { kind, phase: "error", errorCode: kind === "install" ? "install_failed" : "update_failed" });
      }
    } finally {
      busy.delete(id);
    }
  }

  const handler: RouteHandler = async ({ req, res, pathname }) => {
    const root = `${deps.basePath}/models/cli-runtimes`;
    if (pathname !== root && pathname !== `${root}/action`) return false;
    const send = (status: number, payload: unknown) => {
      deps.http.writeJson(res, status, payload);
      return true;
    };
    if (!deps.security.isTerminalAuthorized(req)) return send(401, { error: "unauthorized" });
    if (pathname === root) {
      if (req.method !== "GET") return send(405, { error: "method_not_allowed" });
      const refresh = new URL(req.url ?? "/", "http://localhost").searchParams.get("refresh") === "1";
      await Promise.all(CLI_RUNTIME_IDS.map((id) => read(id, refresh)));
      return send(200, snapshot(deps.isLocalCliRequest(req)));
    }
    if (req.method !== "POST") return send(405, { error: "method_not_allowed" });
    if (!deps.isLocalCliRequest(req)) return send(403, { error: "local_only" });
    if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") return send(415, { error: "json_required" });
    const body = parseCliRuntimeActionBody(await deps.http.readJsonBody<unknown>(req).catch(() => null));
    if (!body) return send(400, { error: "invalid_request" });
    const { id, action } = body;
    // Reserve before the first async lookup so concurrent updates cannot both pass admission.
    if (busy.has(id)) return send(409, { error: "busy" });
    busy.add(id);
    const exe = action === "update" ? await cli.resolve(id).catch(() => undefined) : undefined;
    if ((action === "update" && !exe) || platform === "other" || lifetime.signal.aborted) {
      busy.delete(id);
      return send(409, { error: action === "update" && !exe ? "missing" : "unsupported_platform" });
    }
    if (exe && (!local.has(id) || local.get(id)?.status === "missing")) {
      local.set(id, { source: exe.source, status: "installed", installedVersion: null });
    }
    transition(id, { phase: "starting", kind: action });
    const accepted = snapshot(true);
    setImmediate(() => { void perform(body, exe); });
    return send(202, accepted);
  };
  return { handler, snapshot, dispose: () => lifetime.abort() };
}
