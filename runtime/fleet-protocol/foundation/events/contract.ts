/**
 * Shared console real-time events WebSocket contract.
 *
 * Pure, runtime-agnostic definitions (Node, browser, Desktop, Mobile) — no Web APIs,
 * no Node built-ins, and no server implementation.
 *
 * Transport flow:
 * - `POST /api/v1/events/ticket` (empty body or `{}`) issues a short-lived one-use upgrade ticket.
 * - `GET /api/v1/events/ws?ticket=<value>` upgrades to a server-push UTF-8 JSON WebSocket carrying
 *   all console event channels (objectives, commodore, approvals, browser/computer-use, settings,
 *   and agent observability `session:updated` / `session:attention`) plus 30-second `heartbeat` frames.
 */

/** HTTP endpoint issuing a short-lived single-use upgrade ticket for `EVENTS_WS_PATH`. */
export const EVENTS_TICKET_PATH = "/api/v1/events/ticket";

/** Fixed WebSocket upgrade path for the unified console real-time event stream. */
export const EVENTS_WS_PATH = "/api/v1/events/ws";

/** Heartbeat frame interval emitted by the server on open event WebSockets (milliseconds). */
export const EVENTS_HEARTBEAT_INTERVAL_MS = 30_000;

/** Maximum incoming client->server WebSocket payload size (server-push channel; small cap). */
export const EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES = 16 * 1024;

/** Maximum buffered outgoing bytes per subscriber before terminating a stalled consumer. */
export const EVENTS_WS_MAX_BUFFERED_BYTES = 4 * 1024 * 1024;

/** Wire envelope pushed by the server over `EVENTS_WS_PATH`. */
export interface ConsoleEventWireFrame {
  readonly event: string;
  readonly data: unknown;
}

/** Parsed console event frame matching the `(event, data: string)` listener contract. */
export interface ParsedConsoleEventFrame {
  readonly event: string;
  readonly data: string;
}

/** Encode one console event into a UTF-8 JSON WebSocket text frame. */
export function encodeConsoleEventFrame(event: string, data: unknown): string {
  return JSON.stringify({ event, data });
}

/**
 * Parse a UTF-8 JSON WebSocket text frame from `EVENTS_WS_PATH`.
 * Returns `null` for malformed or unknown frames.
 */
export function parseConsoleEventFrame(raw: string): ParsedConsoleEventFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.event !== "string" || record.event.length === 0) return null;
  if (!("data" in record) || record.data === undefined) return null;
  const serialized = JSON.stringify(record.data);
  if (typeof serialized !== "string") return null;
  return { event: record.event, data: serialized };
}
