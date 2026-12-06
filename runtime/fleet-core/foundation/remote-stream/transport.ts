import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type * as http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  REMOTE_STREAM_MAX_PACKET_BYTES,
  REMOTE_STREAM_PUBLISHER_WS_PATH,
  REMOTE_STREAM_VIEWER_TICKET_PATH,
  REMOTE_STREAM_VIEWER_WS_PATH,
  type RemoteStreamChannel,
} from "@fleet-console/protocol/foundation/remote-stream/contract";
import type { RouteHandler, UpgradeHandler } from "@fleet-console/infra/http/routing";

import type { RemoteStreamHub } from "./hub.js";
import type { RemoteStreamTicketContext, RemoteStreamTicketRegistry } from "./tickets.js";
import type { RemoteStreamSocket } from "./types.js";

export interface RemoteStreamWebSocketServerLike {
  handleUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    cb: (ws: RemoteStreamSocket) => void,
  ): void;
  close(): void;
}

export interface RemoteStreamRequestLifetime {
  readonly isLive: () => boolean;
  readonly touch: () => boolean;
}

export interface RemoteStreamTransportDeps {
  readonly hub: RemoteStreamHub;
  readonly tickets: RemoteStreamTicketRegistry;
  /** Resolve the viewer principal for `POST /api/v1/remote-stream/ticket`. */
  readonly resolveViewerTicketPrincipal: (
    req: http.IncomingMessage,
  ) =>
    | { readonly ok: true; readonly context: RemoteStreamTicketContext }
    | { readonly ok: false; readonly status: 401 | 403; readonly error: string };
  /**
   * Resolve the live connection binding on `GET /api/v1/remote-stream/ws` upgrade so a ticket
   * can only be consumed on the exact listener and remote session it was issued for.
   */
  readonly resolveViewerUpgradeBinding: (
    req: http.IncomingMessage,
  ) => { readonly audience: "local" | "remote"; readonly sessionHandle: string | null } | null;
  /** Resolve the live request lifetime bound to the viewer WS upgrade. */
  readonly requestLifetime: (req: http.IncomingMessage) => RemoteStreamRequestLifetime;
  /**
   * Authorize a loopback managed Desktop publisher on `GET /api/v1/desktop/remote-stream/ws`.
   * Returns the authorized channels and a live proof check bound to the managed lock/owner,
   * or null to reject the upgrade.
   */
  readonly authorizePublisherUpgrade: (
    req: http.IncomingMessage,
  ) => {
    readonly authorizedChannels: ReadonlySet<RemoteStreamChannel>;
    readonly isLive: () => boolean;
  } | null;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly readBodyText?: (req: http.IncomingMessage, maxBytes: number) => Promise<string | null>;
  readonly createWebSocketServer?: (options: {
    readonly noServer: true;
    readonly maxPayload: number;
  }) => RemoteStreamWebSocketServerLike;
}

export interface RemoteStreamTransport {
  readonly handleTicketRoute: RouteHandler;
  readonly handleViewerUpgrade: UpgradeHandler;
  readonly handlePublisherUpgrade: UpgradeHandler;
  close(): void;
}

const FLEET_CONSOLE_PACKAGE_NAME = "@dotobokuri/fleet-console";
const TICKET_BODY_MAX_BYTES = 4 * 1024;

function resolveConsolePackageRequire(currentFile: string, fallback: ReturnType<typeof createRequire>) {
  const explicitRoot = process.env.FLEET_CONSOLE_PACKAGE_ROOT;
  if (explicitRoot) {
    const explicitPackageJson = path.join(explicitRoot, "package.json");
    if (isFleetConsolePackage(explicitPackageJson)) return createRequire(explicitPackageJson);
  }
  let dir = path.dirname(currentFile);
  while (true) {
    const packageJson = path.join(dir, "package.json");
    if (isFleetConsolePackage(packageJson)) return createRequire(packageJson);
    const nested = path.join(dir, "runtime", "fleet-console", "package.json");
    if (isFleetConsolePackage(nested)) return createRequire(nested);
    const sibling = path.join(dir, "..", "..", "fleet-console", "package.json");
    if (isFleetConsolePackage(sibling)) return createRequire(sibling);
    const parent = path.dirname(dir);
    if (parent === dir) return fallback;
    dir = parent;
  }
}

function isFleetConsolePackage(packageJson: string): boolean {
  if (!existsSync(packageJson)) return false;
  try {
    const manifest = JSON.parse(readFileSync(packageJson, "utf8")) as { readonly name?: unknown };
    return manifest.name === FLEET_CONSOLE_PACKAGE_NAME;
  } catch {
    return false;
  }
}

const anchoredRequire = resolveConsolePackageRequire(
  fileURLToPath(import.meta.url),
  createRequire(import.meta.url),
);

/**
 * Transport handlers for the shared remote stream hub:
 * - `POST /api/v1/remote-stream/ticket`: issues one-use viewer WS ticket (accepts empty body or `{}`).
 * - `GET /api/v1/remote-stream/ws?ticket=...`: viewer WS upgrade (never accepts chat tickets).
 * - `GET /api/v1/desktop/remote-stream/ws`: managed Desktop loopback publisher WS upgrade.
 */
export function createRemoteStreamTransport(deps: RemoteStreamTransportDeps): RemoteStreamTransport {
  let wsServer: RemoteStreamWebSocketServerLike | null = null;
  const readBody = deps.readBodyText ?? readBoundedUtf8Body;

  function getWebSocketServer(): RemoteStreamWebSocketServerLike {
    if (wsServer) return wsServer;
    if (deps.createWebSocketServer) {
      wsServer = deps.createWebSocketServer({
        noServer: true,
        maxPayload: REMOTE_STREAM_MAX_PACKET_BYTES,
      });
      return wsServer;
    }
    const { WebSocketServer } = anchoredRequire("ws") as {
      readonly WebSocketServer: new (options: {
        readonly noServer: true;
        readonly maxPayload: number;
      }) => RemoteStreamWebSocketServerLike;
    };
    wsServer = new WebSocketServer({
      noServer: true,
      maxPayload: REMOTE_STREAM_MAX_PACKET_BYTES,
    });
    return wsServer;
  }

  const handleTicketRoute: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== REMOTE_STREAM_VIEWER_TICKET_PATH) return false;
    if (req.method !== "POST") {
      deps.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    const principal = deps.resolveViewerTicketPrincipal(req);
    if (!principal.ok) {
      deps.writeJson(res, principal.status, { error: principal.error });
      return true;
    }

    // Empty body or `{}` is accepted; target selection happens exclusively on wire `subscribe`.
    const raw = await readBody(req, TICKET_BODY_MAX_BYTES);
    if (raw === null) {
      deps.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        deps.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.keys(parsed).length > 0) {
        deps.writeJson(res, 400, { error: "invalid_request" });
        return true;
      }
    }

    const issued = deps.tickets.issue(principal.context);
    res.setHeader("Cache-Control", "no-store");
    deps.writeJson(res, 200, issued);
    return true;
  };

  const handleViewerUpgrade: UpgradeHandler = ({ req, socket, head, pathname }) => {
    if (pathname !== REMOTE_STREAM_VIEWER_WS_PATH) return false;
    const binding = deps.resolveViewerUpgradeBinding(req);
    if (!binding) {
      socket.destroy();
      return true;
    }
    const url = readUpgradeUrl(req);
    const ticketContext = deps.tickets.consume(
      url.searchParams.get("ticket"),
      (ctx) => ctx.audience === binding.audience && ctx.sessionHandle === binding.sessionHandle,
    );
    if (!ticketContext) {
      socket.destroy();
      return true;
    }
    const lifetime = deps.requestLifetime(req);
    if (!lifetime.isLive()) {
      socket.destroy();
      return true;
    }

    const server = getWebSocketServer();
    server.handleUpgrade(req, socket, head, (ws) => {
      if (!lifetime.isLive()) {
        ws.close(1008, "session_ended");
        return;
      }
      deps.hub.attachViewer(ws, {
        viewerId: crypto.randomUUID(),
        audience: ticketContext.audience,
        sessionHandle: ticketContext.sessionHandle,
        access: ticketContext.access,
        client: ticketContext.client,
        canViewBrowser: ticketContext.canViewBrowser,
        isLive: lifetime.isLive,
        touch: lifetime.touch,
      });
    });
    return true;
  };

  const handlePublisherUpgrade: UpgradeHandler = ({ req, socket, head, pathname }) => {
    if (pathname !== REMOTE_STREAM_PUBLISHER_WS_PATH) return false;
    const auth = deps.authorizePublisherUpgrade(req);
    if (!auth || auth.authorizedChannels.size === 0 || !auth.isLive()) {
      socket.destroy();
      return true;
    }
    const server = getWebSocketServer();
    server.handleUpgrade(req, socket, head, (ws) => {
      if (!auth.isLive()) {
        ws.close(1008, "publisher_revoked");
        return;
      }
      deps.hub.attachPublisher(ws, {
        publisherId: crypto.randomUUID(),
        authorizedChannels: auth.authorizedChannels,
        isLive: auth.isLive,
      });
    });
    return true;
  };

  function close(): void {
    wsServer?.close();
    wsServer = null;
  }

  return {
    handleTicketRoute,
    handleViewerUpgrade,
    handlePublisherUpgrade,
    close,
  };
}

function readUpgradeUrl(req: http.IncomingMessage): URL {
  return new URL(req.url ?? "/", "http://127.0.0.1");
}

async function readBoundedUtf8Body(req: http.IncomingMessage, maxBytes: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return null;
    chunks.push(buf);
  }
  return chunks.length === 0 ? "" : Buffer.concat(chunks).toString("utf8");
}
