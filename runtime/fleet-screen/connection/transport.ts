// The seam between the shared connection behaviour and a runtime's transport.
//
// One implementation of docs/arch-transition-contract.md sections 7.1 and 7.2 lives in this package
// (`createConnection`, exported from `@fleet-console/screen/connection`) and runs in the document of every runtime:
// the browser tab, the Desktop renderer and the Mobile web view. A runtime supplies a `ConnectionTransport` and gets
// back the `ServerConnection` it puts in `ScreenSlots.connections`.
//
// The seam sits above every secret. Tickets, socket addresses, cookies, fingerprints and server origins stay on the
// runtime's side of it: nothing in this file carries one, and the shared part never asks for one. The Desktop main
// process and the Mobile gateway keep credentials, relay, and enforce `closed`; they do not decide connection status.
// The connection decides when to attach again; the side that holds the credential sends the join.
//
// This file is types only.
import type { OpenedSocket, ServerConnection, SocketKind } from "../slots/index.js";

/**
 * Why the connection asks for a join. `"open"`: the connection is being opened, when it is created or after the runtime
 * reports a new pairing; section 7.1's order is fingerprint, join, contract, so a join comes first even while an old
 * session still stands. `"session-lost"`: the connection attaches again by itself after a 401 without a reason.
 * `"reopen"`: the person called `reopen()` on a `closed` connection.
 */
export type JoinCause = "open" | "session-lost" | "reopen";

/**
 * What a join came to, by kind only. The runtime performs the join (`POST /api/v1/join` without a token, with whatever
 * credential it holds) and reports which row of the section 7.1 table the answer was.
 */
export type JoinOutcome =
  /**
   * 2xx. `access` is the success body's level; null when the server sent none (a server older than the contract). Null is
   * not `full`: the connection's `access` stays null, so the screen opens no write, until the contract answer settles
   * what this server is.
   */
  | { readonly kind: "joined"; readonly access: "full" | "monitoring" | null }
  /**
   * Pairing is needed again: 401 to a join without a token, 403 `forbidden` or `host_mismatch`, or a certificate that does
   * not match the pinned fingerprint (in which case no request was sent). The connection becomes `unauthorized`.
   */
  | { readonly kind: "pairing-needed" }
  /**
   * 401 that carries a `reason`, whatever its value: a 1.0 server sends `reclaimed` only, and a value this build does not
   * know closes as well. The connection becomes `closed` and stays so until the person calls `reopen()`.
   */
  | { readonly kind: "ended"; readonly reason: string }
  /**
   * The server was not reached, or answered 429 or 503. `retryAfterMs` is the server's `Retry-After` in milliseconds, or
   * null when it sent none. The connection becomes `reconnecting` and tries again.
   */
  | { readonly kind: "unreachable"; readonly retryAfterMs: number | null };

/**
 * What `ConnectionTransport.request` rejects with when there is no answer from the server to hand back. Any other
 * rejection, the caller's own abort excepted, is read as `unreachable`. An answer the server did give, 401 included, is resolved as a `Response`, never
 * rejected: the shared part reads the status and the `reason` itself, and a 401 that carries a `reason` closes the
 * connection whatever the value.
 */
export interface TransportError extends Error {
  /**
   * `unreachable`: the request did not reach the server. `pairing-needed`: the runtime did not send it, because the
   * server's certificate no longer matches the pinned fingerprint or because the runtime holds no credential for this
   * server.
   */
  readonly transport: "unreachable" | "pairing-needed";
}

/** One server-sent event stream as the runtime carries it. The shared part owns reconnection; this object never reconnects by itself. */
export interface TransportEventStream {
  /** Called once, when the stream is open. Set by the shared part right after `openEvents` returns; an open that happened before that is delivered then. */
  onopen: (() => void) | null;
  /**
   * Called once, when the stream dropped or could not be opened; a failure that happened before this was set is delivered
   * when it is set. The shared part then closes this object, asks the server why with one `GET /api/v1/contract`, and
   * opens a new stream if the answer allows. A dropped stream that was already reported is not reported again.
   */
  onerror: (() => void) | null;
  /** Listen to one named event. `data` is the event's data field, unparsed. */
  on(event: string, listener: (data: string) => void): () => void;
  /** Release the stream and whatever the runtime holds for it upstream. Idempotent. No callback fires after it. */
  close(): void;
}

/**
 * A flag that outlives the document: whether the owner of the server ended this attachment (`closed`). Where a main
 * process or gateway relays, it sees the 401 that carries a reason itself, records `closed` on its own and refuses
 * everything but a `"reopen"` join; the `set` call is then advisory.
 */
export interface ClosedFlag {
  /** Read once when the connection is created. True means: do not contact the server until `reopen()`. */
  get(): boolean;
  /**
   * Called when the connection becomes `closed` (true) and when a join succeeds after `reopen()` (false). The runtime
   * stores true. False is advisory everywhere: what lifts `closed` is the success of the `"reopen"` join itself.
   */
  set(closed: boolean): void;
}

/** What a runtime supplies for one server. */
export interface ConnectionTransport {
  /**
   * One HTTP exchange with this server. `path` is a contract path, "/api/v1/...": the shared part passes nothing else
   * and the runtime accepts nothing else. Resolves with the server's answer whatever its status. Rejects with a
   * `TransportError` when there is none. A request the caller aborted through `init.signal` rejects with the abort
   * error as it is: that error goes back to the caller and never changes the connection's status.
   */
  request(path: string, init?: RequestInit): Promise<Response>;
  /**
   * Attach with the credential the runtime holds. The shared part joins first whenever it opens the connection
   * (`"open"`), so `access` is known from the start; a connection created `closed` is not joined until `reopen()`.
   * A runtime sends only a `"reopen"` join to the server while it holds the connection `closed`, and lifts its own
   * `closed` before it resolves that join as `joined`, so the contract request that follows is not refused.
   *
   * Null where this server admits the runtime without a join (the home server): the connection's access is then `full`
   * from the start and a 401 is never answered with a join. The shared part calls it at most once per opening and per
   * loss of session, and never concurrently.
   */
  readonly join: ((cause: JoinCause) => Promise<JoinOutcome>) | null;
  /** Open one event stream on a contract path. Returns at once; opening and failure arrive through the returned object. */
  openEvents(path: string): TransportEventStream;
  /**
   * Open one socket of the given kind. Ticket issue, the socket's address and the upgrade all happen inside this
   * function; `fields` is the ticket request's body as section 7.2 lists it. Resolves with the socket and the grant,
   * rejects with a `SocketOpenError` (`refused` or `unreachable`; `unavailable` is the shared part's own).
   *
   * A ticket request answered 401 is reported as `unreachable` with code `"unauthorized"`. The shared part then learns
   * the reason with its one contract request, joins again if the table allows, and calls this function once more.
   * A ticket request the runtime did not send, because the certificate no longer matches or it holds no credential, is
   * reported the same way; the contract request that follows is then rejected with `pairing-needed` and the connection
   * becomes `unauthorized`.
   * The returned socket keeps frames and a close that arrive before `onmessage` and `onclose` are set.
   */
  openSocket(kind: SocketKind, fields: Readonly<Record<string, string>>): Promise<OpenedSocket>;
  /**
   * An address the document may open directly for a contract path: <img>, downloads. It lies under the document's own
   * origin (web) or is the runtime's relay address; it never carries another console's origin, host or port.
   */
  mediaUrl(path: string): string;
  readonly closedFlag: ClosedFlag;
}

export interface CreateConnectionOptions {
  /** `ServerConnection.id`, issued by the runtime. */
  readonly id: string;
  /** Optional `ServerConnection.machineId` shared with the home Console's unified sidebar layout. */
  readonly machineId?: string;
  readonly kind: ServerConnection["kind"];
  /** Display values the runtime owns. The shared part passes them through untouched. */
  readonly label: ServerConnection["label"];
  readonly detail: ServerConnection["detail"];
  readonly mark: ServerConnection["mark"];
  /** The lowest contract minor this screen build needs. Defaults to the screen's own constant. */
  readonly requiredMinor?: number;
  /** Bounds of the wait between attempts while `reconnecting`. A server's `Retry-After` wins over both. */
  readonly reconnect?: { readonly baseMs?: number; readonly maxMs?: number };
  /** Timers, for tests. Defaults to the global ones. */
  readonly timers?: {
    setTimeout(handler: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

/** The connection a runtime puts in `ScreenSlots.connections`, plus the calls only the runtime makes. */
export interface ManagedConnection extends ServerConnection {
  /**
   * The runtime's one way to say that conditions changed outside the document: the network came back (`"online"`) or the
   * device or app woke up (`"resume"`). A runtime also calls it with `"online"` when a server it manages has just come
   * up. While `reconnecting` the connection tries again now instead of waiting out its timer. While `open` it checks its
   * open streams and sockets, since a sleep can kill them without an error. While `incompatible` it asks for the contract
   * once more: unless the answer is still a 404 or a version this screen cannot use, the connection opens again from the
   * start (join with `"open"`, then the contract), since a server that was updated has restarted and lost its sessions.
   * In `closed` and `unauthorized` it does nothing. `reopen()` on an `incompatible` connection does the same check when
   * the person asks for it.
   */
  wake(reason: "online" | "resume"): void;
  /**
   * The runtime's way to say that this server was paired again: `manage.add` succeeded for a server whose connection was
   * `unauthorized`. The connection goes through `connecting` and opens as if created (join with `"open"`, then the
   * contract). In any other status it does nothing.
   */
  paired(): void;
  /** Close every stream and socket and stop every timer. The connection is not used afterwards. */
  dispose(): void;
}

/** Signature of `createConnection`, exported from `@fleet-console/screen/connection`. */
export type CreateConnection = (transport: ConnectionTransport, options: CreateConnectionOptions) => ManagedConnection;
