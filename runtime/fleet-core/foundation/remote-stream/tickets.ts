import crypto from "node:crypto";
import type { RemoteStreamClientKind } from "./types.js";

export interface RemoteStreamTicket {
  readonly ticket: string;
  readonly ttlMs: number;
  readonly role: "viewer";
}

export interface RemoteStreamTicketContext {
  readonly audience: "local" | "remote";
  readonly sessionHandle: string | null;
  readonly access: "full" | "monitoring" | null;
  readonly client: RemoteStreamClientKind;
  readonly canViewBrowser: boolean;
}

export interface RemoteStreamTicketRegistryDeps {
  readonly ttlMs?: number;
  readonly now?: () => number;
  readonly randomTicket?: () => string;
}

export interface RemoteStreamTicketRegistry {
  readonly ttlMs: number;
  issue(context: RemoteStreamTicketContext): RemoteStreamTicket;
  consume(
    ticket: string | null,
    match?: (context: RemoteStreamTicketContext) => boolean,
  ): RemoteStreamTicketContext | null;
  invalidateForSession(sessionHandle: string): void;
  prune(): void;
}

interface StoredRemoteStreamTicket {
  readonly expiresAt: number;
  readonly context: RemoteStreamTicketContext;
}

const DEFAULT_REMOTE_STREAM_TICKET_TTL_MS = 10_000;

/**
 * Dedicated short-lived one-use ticket registry for `POST /api/v1/remote-stream/ticket`
 * -> `GET /api/v1/remote-stream/ws`. Isolated from Agent Chat tickets so neither ticket
 * type can be exchanged across transports.
 */
export function createRemoteStreamTicketRegistry(
  deps: RemoteStreamTicketRegistryDeps = {},
): RemoteStreamTicketRegistry {
  const ttlMs = deps.ttlMs ?? DEFAULT_REMOTE_STREAM_TICKET_TTL_MS;
  const now = deps.now ?? Date.now;
  const randomTicket = deps.randomTicket ?? (() => crypto.randomBytes(32).toString("base64url"));
  const tickets = new Map<string, StoredRemoteStreamTicket>();

  function issue(context: RemoteStreamTicketContext): RemoteStreamTicket {
    prune();
    const ticket = randomTicket();
    tickets.set(ticket, { context, expiresAt: now() + ttlMs });
    return { ticket, ttlMs, role: "viewer" };
  }

  function consume(
    ticket: string | null,
    match?: (context: RemoteStreamTicketContext) => boolean,
  ): RemoteStreamTicketContext | null {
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
