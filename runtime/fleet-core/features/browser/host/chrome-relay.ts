import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FLEET_CHROME_LIMIT, FLEET_CHROME_PATH, isFleetChromeStatus, supportsChromePreview, commodoreOfBrowserSpace, type FleetChromeCommand, type FleetChromeResult, type FleetChromeStatus, type FleetChromeUpload } from "@fleet-console/protocol/desktop";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { createChromePreviews, type ChromePreviewContext } from "./chrome-preview.js";

interface RelayDeps {
  onPreviewChange?: () => void;
  isLoopbackListener(req: IncomingMessage): boolean;
  managerGate(req: IncomingMessage): "ok" | "missing" | "forbidden";
  readJsonBody<T>(req: IncomingMessage, maxBytes: number): Promise<T | null>;
  writeJson(res: ServerResponse, status: number, body: unknown): void;
  encodeSseData(event: string, payload: unknown): string;
}

/** Fetching files adds to the command's own time. */
const UPLOAD_TIMEOUT_MS = 180_000;

const offline = { error: "chrome_disconnected" };

/** A live manager stream is the only command sink. A replacement never inherits pending inputs. */
export function createChromeRelay(deps: RelayDeps) {
  let stream: ServerResponse | undefined;
  let channel: string | undefined;
  let status: FleetChromeStatus | null = null;
  const pending = new Map<string, (result: FleetChromeResult) => void>();
  /** Files the current calls may upload. Desktop can fetch nothing else from this machine. */
  const offered = new Map<string, string>();

  const uploads = {
    /** Chrome opens a path itself when it runs on this machine's system. WSL and SSH Consoles run on another. */
    delivery(): "path" | "transfer" | "unsupported" {
      if (!status || status.platform === process.platform) return "path";
      return status.receivesFiles === true ? "transfer" : "unsupported";
    },
    offer(file: string): FleetChromeUpload {
      const id = randomUUID();
      offered.set(id, file);
      return { id, name: path.basename(file) };
    },
    withdraw(files: readonly FleetChromeUpload[]) { for (const { id } of files) offered.delete(id); },
  };

  const preview = createChromePreviews(send, deps.onPreviewChange);

  function disconnect() {
    const previous = stream;
    stream = undefined;
    channel = undefined;
    status = null;
    preview.release();
    for (const settle of pending.values()) settle(offline);
    previous?.end();
  }

  async function run(command: FleetChromeCommand, signal?: AbortSignal, context?: ChromePreviewContext): Promise<FleetChromeResult> {
    const { action, owner, participant } = command;
    if (action === "release" || action === "cleanup") {
      preview.release(owner, action === "release" ? participant : undefined);
      return send(command, signal);
    }
    const result = send(command, signal);
    if (!context || !commodoreOfBrowserSpace(context.spaceId) || signal?.aborted ||
        !status?.connected || !supportsChromePreview(status.version) ||
        action === "tabs_context" || action === "compare_tabs") return result;
    const finish = preview.track(command, context, signal);
    try { return await result; }
    finally { finish(); }
  }

  function send(command: FleetChromeCommand, signal?: AbortSignal): Promise<FleetChromeResult> {
    const sink = stream;
    if (!sink || sink.writableEnded || sink.destroyed || !status || (!status.connected && command.action !== "setup" && command.action !== "copy")) return Promise.resolve(offline);
    if (signal?.aborted) return Promise.resolve({ error: "chrome_cancelled" });
    if (pending.size >= 64 || sink.writableNeedDrain) return Promise.resolve({ error: "chrome_busy" });
    const id = randomUUID();
    const frame = deps.encodeSseData("request", { id, command });
    if (Buffer.byteLength(frame) > FLEET_CHROME_LIMIT) return Promise.resolve({ error: "chrome_request_too_large" });
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish({ error: "chrome_timeout" }), command.uploads?.length ? UPLOAD_TIMEOUT_MS : 60_000);
      const abort = () => finish({ error: "chrome_cancelled" });
      function finish(result: FleetChromeResult) {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(result);
      }
      pending.set(id, finish);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        sink.write(frame);
      } catch {
        finish(offline);
        if (stream === sink) disconnect();
      }
    });
  }

  const route: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== FLEET_CHROME_PATH) return false;
    const fail = (code: number) => { deps.writeJson(res, code, { error: "chrome_relay_rejected" }); return true; };
    if (!deps.isLoopbackListener(req)) return fail(404);
    const gate = deps.managerGate(req);
    if (gate !== "ok") return fail(gate === "missing" ? 401 : 403);
    if (req.method === "GET") {
      disconnect();
      stream = res;
      channel = randomUUID();
      res.setTimeout?.(0);
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      res.write(deps.encodeSseData("ready", channel));
      let cleanedUp = false;
      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        clearInterval(keepAlive);
        if (stream === res) disconnect();
      };
      const keepAlive = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          cleanup();
          return;
        }
        try {
          res.write(": ping\n\n");
        } catch {
          cleanup();
        }
      }, 10_000);
      keepAlive.unref?.();
      res.once("close", cleanup);
      res.once("error", cleanup);
      return true;
    }
    if (req.method !== "POST") return fail(405);
    const body = await deps.readJsonBody<Record<string, unknown>>(req, FLEET_CHROME_LIMIT + 4096);
    if (!body || !channel || body.channel !== channel) return fail(409);
    if (typeof body.file === "string") {
      const file = offered.get(body.file);
      const data = file === undefined ? null : await fs.readFile(file).catch(() => null);
      if (!data) return fail(404);
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": data.byteLength, "Cache-Control": "no-store" }).end(data);
      return true;
    }
    if (typeof body.id === "string") {
      const result = body.result as FleetChromeResult | undefined;
      if (!result || typeof result !== "object" || (result.error !== undefined && typeof result.error !== "string")) return fail(400);
      pending.get(body.id)?.(result);
    } else if (isFleetChromeStatus(body.status)) {
      if (status?.connected && !body.status.connected) for (const settle of pending.values()) settle(offline);
      // Expose only status fields, never an arbitrary manager payload.
      const { installed, connected, version, availableVersion, platform, error, activeGroup, receivesFiles } = body.status;
      status = { installed, connected, version, availableVersion, platform, error, activeGroup, receivesFiles: receivesFiles === true };
      if (!connected || !supportsChromePreview(version)) preview.release();
    } else return fail(400);
    res.writeHead(204).end();
    return true;
  };
  return { route, run, uploads, previews: preview.previews, previewFrame: preview.previewFrame, connected: () => status?.connected === true, attached: () => stream !== undefined && status !== null, status: () => status, dispose: disconnect };
}
