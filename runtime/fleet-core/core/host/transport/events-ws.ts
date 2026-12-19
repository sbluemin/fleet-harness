import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type * as http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  EVENTS_TICKET_PATH,
  EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES,
  EVENTS_WS_PATH,
} from "@fleet-console/protocol/foundation/events/contract";
import type { PresenceDeviceKind } from "@fleet-console/protocol/foundation/presence/contract";
import type { RouteHandler, UpgradeHandler } from "@fleet-console/infra/http/routing";

export type EventsWsClientKind = "desktop" | "browser" | "objective-browser";

export interface EventsWsPresenceNegotiation {
  readonly kind: PresenceDeviceKind;
  readonly profileKey?: string;
}

export interface EventsWsTicket {
  readonly ticket: string;
  readonly ttlMs: number;
  readonly role: "events";
}

export interface EventsWsTicketContext {
  readonly audience: "local" | "remote";
  readonly sessionHandle: string | null;
  readonly access: "full" | "monitoring" | null;
  readonly client: EventsWsClientKind;
  readonly remoteDesktop: boolean;
  readonly pairingId?: string | null;
  readonly presence?: EventsWsPresenceNegotiation | null;
  readonly objectiveHandoffVersion?: number | null;
}

export interface EventsWsTicketRegistryDeps {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomTicket?: () => string;
}

export interface EventsWsTicketRegistry {
  readonly ttlMs: number;
  issue(context: EventsWsTicketContext): EventsWsTicket;
  consume(
    ticket: string | null,
    match?: (context: EventsWsTicketContext) => boolean,
  ): EventsWsTicketContext | null;
  invalidateForSession(sessionHandle: string): void;
  prune(): void;
}

export interface EventsWsSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string, cb?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "message", listener: (data: unknown) => void): void;
}

export interface EventsWsServerLike {
  handleUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    cb: (ws: EventsWsSocket) => void,
  ): void;
  close(): void;
}

export interface EventsWsRequestLifetime {
  readonly isLive: () => boolean;
  readonly touch: () => boolean;
}

export interface EventsWsTransportDeps {
  readonly tickets: EventsWsTicketRegistry;
  /** Resolve the principal (including `x-fleet-browser-view` classification) for `POST /api/v1/events/ticket`. */
  readonly resolveTicketPrincipal: (
    req: http.IncomingMessage,
  ) =>
    | { readonly ok: true; readonly context: EventsWsTicketContext }
    | { readonly ok: false; readonly status: 401 | 403; readonly error: string };
  /**
   * Resolve the live connection binding on `GET /api/v1/events/ws` upgrade so a ticket can only be
   * consumed on the exact listener and remote session it was issued for.
   */
  readonly resolveUpgradeBinding: (
    req: http.IncomingMessage,
  ) => { readonly audience: "local" | "remote"; readonly sessionHandle: string | null } | null;
  /** Live request lifetime bound to the WS upgrade. */
  readonly requestLifetime: (req: http.IncomingMessage) => EventsWsRequestLifetime;
  /** Invoked once an upgrade succeeds and the ticket has been consumed. */
  readonly onConnected: (ws: EventsWsSocket, context: EventsWsTicketContext) => void;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
  readonly readBodyText?: (req: http.IncomingMessage, maxBytes: number) => Promise<string | null>;
  readonly createWebSocketServer?: (options: {
    readonly noServer: true;
    readonly maxPayload: number;
  }) => EventsWsServerLike;
}

export interface EventsWsTransport {
  readonly handleTicketRoute: RouteHandler;
  readonly handleUpgrade: UpgradeHandler;
  close(): void;
}

interface StoredEventsTicket {
  readonly expiresAt: number;
  readonly context: EventsWsTicketContext;
}

const DEFAULT_EVENTS_TICKET_TTL_MS = 10_000;
const TICKET_BODY_MAX_BYTES = 4 * 1024;
const FLEET_CONSOLE_PACKAGE_NAME = "@dotobokuri/fleet-console";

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
 * Dedicated short-lived one-use ticket registry for `POST /api/v1/events/ticket`
 * -> `GET /api/v1/events/ws`. Isolated from Agent Chat and Remote Stream tickets so no
 * ticket can ever be exchanged across transports.
 */
export function createEventsTicketRegistry(
  deps: EventsWsTicketRegistryDeps = {},
): EventsWsTicketRegistry {
  const ttlMs = deps.ttlMs ?? DEFAULT_EVENTS_TICKET_TTL_MS;
  const now = deps.now ?? Date.now;
  const randomTicket = deps.randomTicket ?? (() => crypto.randomBytes(32).toString("base64url"));
  const tickets = new Map<string, StoredEventsTicket>();

  function issue(context: EventsWsTicketContext): EventsWsTicket {
    prune();
    const ticket = randomTicket();
    tickets.set(ticket, { context, expiresAt: now() + ttlMs });
    return { ticket, ttlMs, role: "events" };
  }

  function consume(
    ticket: string | null,
    match?: (context: EventsWsTicketContext) => boolean,
  ): EventsWsTicketContext | null {
    prune();
    if (!ticket) return null;
    const stored = tickets.get(ticket);
    if (!stored || stored.expiresAt <= now()) {
      tickets.delete(ticket);
      return null;
    }
    // Always burn one-use tickets on lookup, including binding mismatches.
    tickets.delete(ticket);
    if (match && !match(stored.context)) return null;
    return stored.context;
  }

  function invalidateForSession(sessionHandle: string): void {
    for (const [ticket, stored] of tickets) {
      if (stored.context.sessionHandle === sessionHandle) tickets.delete(ticket);
    }
  }

  function prune(): void {
    const current = now();
    for (const [ticket, stored] of tickets) {
      if (stored.expiresAt <= current) tickets.delete(ticket);
    }
  }

  return { ttlMs, issue, consume, invalidateForSession, prune };
}

/**
 * Transport handlers for the unified console events WebSocket:
 * - `POST /api/v1/events/ticket`: issues a short-lived one-use upgrade ticket (accepts empty body or `{}`).
 * - `GET /api/v1/events/ws?ticket=...`: upgrades authorized subscribers onto the unified event hub.
 */
export function createEventsWsTransport(deps: EventsWsTransportDeps): EventsWsTransport {
  let wsServer: EventsWsServerLike | null = null;
  const readBody = deps.readBodyText ?? readBoundedUtf8Body;

  function getWebSocketServer(): EventsWsServerLike {
    if (wsServer) return wsServer;
    if (deps.createWebSocketServer) {
      wsServer = deps.createWebSocketServer({
        noServer: true,
        maxPayload: EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES,
      });
      return wsServer;
    }
    const { WebSocketServer } = anchoredRequire("ws") as {
      readonly WebSocketServer: new (options: {
        readonly noServer: true;
        readonly maxPayload: number;
      }) => EventsWsServerLike;
    };
    wsServer = new WebSocketServer({
      noServer: true,
      maxPayload: EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES,
    });
    return wsServer;
  }

  const handleTicketRoute: RouteHandler = async ({ req, res, pathname }) => {
    if (pathname !== EVENTS_TICKET_PATH) return false;
    if (req.method !== "POST") {
      deps.writeJson(res, 405, { error: "method_not_allowed" });
      return true;
    }
    const principal = deps.resolveTicketPrincipal(req);
    if (!principal.ok) {
      deps.writeJson(res, principal.status, { error: principal.error });
      return true;
    }
    const rawBody = await readBody(req, TICKET_BODY_MAX_BYTES);
    if (rawBody === null) {
      deps.writeJson(res, 400, { error: "invalid_request" });
      return true;
    }
    const trimmed = rawBody.trim();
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
    deps.writeJson(res, 200, deps.tickets.issue(principal.context));
    return true;
  };

  const handleUpgrade: UpgradeHandler = ({ req, socket, head, pathname }) => {
    if (pathname !== EVENTS_WS_PATH) return false;
    if (req.method !== "GET") {
      socket.destroy();
      return true;
    }
    const binding = deps.resolveUpgradeBinding(req);
    if (binding === null) {
      socket.destroy();
      return true;
    }
    const lifetime = deps.requestLifetime(req);
    if (!lifetime.isLive()) {
      socket.destroy();
      return true;
    }
    const ticket = readQueryParam(req.url, "ticket");
    const context = deps.tickets.consume(
      ticket,
      (candidate) => candidate.audience === binding.audience && candidate.sessionHandle === binding.sessionHandle,
    );
    if (context === null) {
      socket.destroy();
      return true;
    }
    getWebSocketServer().handleUpgrade(req, socket, head, (ws) => {
      if (!lifetime.isLive()) {
        try { ws.terminate(); } catch { /* ignore */ }
        return;
      }
      deps.onConnected(ws, context);
    });
    return true;
  };

  return {
    handleTicketRoute,
    handleUpgrade,
    close(): void {
      if (!wsServer) return;
      const active = wsServer;
      wsServer = null;
      try { active.close(); } catch { /* ignore */ }
    },
  };
}

function readQueryParam(rawUrl: string | undefined, key: string): string | null {
  try {
    const value = new URL(rawUrl ?? "/", "http://127.0.0.1").searchParams.get(key);
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

async function readBoundedUtf8Body(req: http.IncomingMessage, maxBytes: number): Promise<string | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) return null;
      chunks.push(buffer);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}
