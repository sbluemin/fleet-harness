// Shared implementation of docs/arch-transition-contract.md sections 5, 6.1, 7.1 and 7.2.
//
// The connection decides when to attach again; the side that holds the credential sends the join.
// No browser or desktop global is read here — every network call, credential and storage flag
// crosses the injected `ConnectionTransport`.
import {
  API_CONTRACT_PATH,
  judgeApiContract,
  type ApiContractInfo,
} from "@fleet-console/protocol/api/contract";
import {
  EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES,
  encodeConsoleEventFrame,
  parseConsoleEventFrame,
} from "@fleet-console/protocol/foundation/events/contract";
import {
  PRESENCE_EVENTS,
  parsePresenceActivityClientPayload,
  parsePresenceClickClientPayload,
  parsePresenceCursorClientPayload,
} from "@fleet-console/protocol/foundation/presence/contract";

import type {
  ConnectionStatus,
  OpenedSocket,
  PresenceClientFrame,
  ServerEventStream,
  SlotValue,
  SocketKind,
  SocketLike,
  SocketOpenError,
} from "../slots/index.js";
import type {
  ConnectionTransport,
  CreateConnection,
  CreateConnectionOptions,
  JoinCause,
  JoinOutcome,
  ManagedConnection,
  TransportError,
} from "./transport.js";
import { releaseFailedResponse } from "./response-body.js";
import { CONSOLE_USE_WINDOW_FRAME } from "@fleet-console/protocol/features/console-use/shared/contract";
import { followRequest, withActor } from "./actor.js";

/** Lowest API contract minor this screen build requires (contract section 5). */
export const REQUIRED_API_MINOR = 1;

const DEFAULT_RECONNECT_BASE_MS = 1_000;
const DEFAULT_RECONNECT_MAX_MS = 15_000;
const STREAM_STALE_AFTER_MS = 75_000;
const STREAM_FRESHNESS_GRACE_MS = 1_500;

type HaltedStatus = "closed" | "unauthorized" | "incompatible";
type ContractProbeOutcome = "reopen-transport" | "wait-reconnect" | "stop";
type JoinAttemptOutcome = "ok" | "unauthorized" | "closed" | "reconnecting";

interface MutableSlotValue<T> extends SlotValue<T> {
  set(next: T): void;
}

interface ConnectionTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Rejected by `ServerConnection.request` when the connection is halted (`closed`, `unauthorized`, `incompatible`, or disposed). */
export class ConnectionHaltedError extends Error {
  readonly connectionId: string;
  readonly status: HaltedStatus;

  constructor(connectionId: string, status: HaltedStatus = "closed") {
    super(`Connection "${connectionId}" is ${status}`);
    this.name = "ConnectionHaltedError";
    this.connectionId = connectionId;
    this.status = status;
  }
}

/** Build a `SocketOpenError` matching contract section 7.2. */
export function createSocketOpenError(
  kind: SocketOpenError["kind"],
  code: string | null,
  message?: string,
): SocketOpenError {
  const err = new Error(message ?? `Socket open failed (${kind}${code ? `: ${code}` : ""})`) as Error & {
    kind: SocketOpenError["kind"];
    code: string | null;
  };
  err.name = "SocketOpenError";
  err.kind = kind;
  err.code = code;
  return err;
}

/** Build a `TransportError` for runtimes implementing `ConnectionTransport.request`. */
export function createTransportError(
  transport: TransportError["transport"],
  message?: string,
): TransportError {
  const err = new Error(message ?? `Transport error (${transport})`) as Error & {
    transport: TransportError["transport"];
  };
  err.name = "TransportError";
  err.transport = transport;
  return err;
}

function createSlotValue<T>(initial: T): MutableSlotValue<T> {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: T): void {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHaltedStatus(status: ConnectionStatus): status is HaltedStatus {
  return status === "closed" || status === "unauthorized" || status === "incompatible";
}

function assertContractPath(path: string): string {
  if (!path.startsWith("/api/v1/")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  const pathname = path.split(/[?#]/u, 1)[0] ?? "";
  if (pathname.includes("\\") || pathname.split("/").includes("..")) {
    throw new Error(`Invalid contract path: ${path}`);
  }
  return path;
}

function classifyTransportError(error: unknown): TransportError["transport"] {
  if (isRecord(error) && error.transport === "pairing-needed") {
    return "pairing-needed";
  }
  return "unreachable";
}

function isSocketOpenError(error: unknown): error is SocketOpenError {
  return isRecord(error)
    && (error.kind === "refused" || error.kind === "unreachable" || error.kind === "unavailable")
    && (typeof error.code === "string" || error.code === null);
}

function isTicketUnauthorizedError(error: unknown): boolean {
  return isSocketOpenError(error) && error.kind === "unreachable" && error.code === "unauthorized";
}

export function parseApiContractInfo(value: unknown): ApiContractInfo | null {
  if (!isRecord(value)) return null;
  if (!isRecord(value.contract) || !isRecord(value.server) || !Array.isArray(value.capabilities)) return null;
  const { major, minor } = value.contract;
  const { id, version } = value.server;
  if (
    typeof major !== "number"
    || !Number.isInteger(major)
    || typeof minor !== "number"
    || !Number.isInteger(minor)
  ) {
    return null;
  }
  if (typeof id !== "string" || typeof version !== "string") return null;
  if (!value.capabilities.every((item) => typeof item === "string")) return null;
  return {
    contract: { major, minor },
    server: { id, version },
    capabilities: [...value.capabilities],
  };
}

function parseRetryAfterMs(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d+$/u.test(trimmed)) {
    return Math.max(0, Number.parseInt(trimmed, 10) * 1_000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now());
  }
  return null;
}

async function readClonedJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.clone().json();
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Any 401 with a non-empty `reason` ends the session as `closed` without auto-rejoining (section 7.1). */
function hasSessionEndReason(body: Record<string, unknown> | null): boolean {
  return typeof body?.reason === "string" && body.reason.trim().length > 0;
}

function defaultTimers(): ConnectionTimers {
  return {
    setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
    clearTimeout: (handle) => {
      globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
    },
  };
}

/**
 * Single point of contact with `ConnectionTransport`. Keeping every transport call behind this adapter
 * limits the surface that changes if the transport seam evolves.
 */
function bindTransport(transport: ConnectionTransport) {
  return {
    hasJoin: transport.join !== null,
    readClosedFlag: (): boolean => transport.closedFlag.get(),
    writeClosedFlag: (closed: boolean): void => {
      transport.closedFlag.set(closed);
    },
    request: async (path: string, init?: RequestInit): Promise<Response> => releaseFailedResponse(await transport.request(path, init)),
    join: (cause: JoinCause): Promise<JoinOutcome> => {
      if (transport.join === null) {
        throw new Error("Join called on a transport with join === null");
      }
      return transport.join(cause);
    },
    openSocket: (kind: SocketKind, fields: Readonly<Record<string, string>>): Promise<OpenedSocket> =>
      transport.openSocket(kind, fields),
    mediaUrl: (path: string): string => transport.mediaUrl(path),
  };
}

interface EventSubscriber {
  readonly state: MutableSlotValue<"connecting" | "open" | "closed">;
  readonly listenersByEvent: Map<string, Set<(data: string) => void>>;
  closed: boolean;
}

interface QueuedJoinEntry<TResult> {
  readonly seq: number;
  readonly cause: JoinCause;
  readonly epoch: number;
  promise: Promise<TResult>;
}

interface InFlightJoinEntry<TResult> {
  readonly seq: number;
  readonly cause: JoinCause;
  readonly epoch: number;
  readonly promise: Promise<TResult>;
}

function canCoalesceJoinCause(targetCause: JoinCause, callerCause: JoinCause): boolean {
  return targetCause === callerCause || callerCause === "session-lost";
}

export interface SingleFlightJoinQueueHooks<TResult> {
  readonly getEpoch: () => number;
  readonly isCancelled: (callerEpoch: number) => boolean;
  readonly cancelledResult: TResult;
  readonly startAttempt: (cause: JoinCause, epoch: number) => Promise<TResult>;
}

export interface SingleFlightJoinQueue<TResult> {
  readonly enqueue: (cause: JoinCause) => Promise<TResult>;
  readonly isBusy: () => boolean;
}

/**
 * Internal single-flight join serializer for `createConnection`.
 *
 * Guarantees at most one `startAttempt` runs at a time, coalesces compatible causes within the same
 * `lifecycleEpoch`, and assigns each waiter a strictly increasing sequence number (`seq`) so a
 * waiter only awaits the in-flight attempt or queued entries strictly ahead of its own `seq`.
 * Because every wait-for edge strictly decreases `seq`, mutual wait cycles cannot occur even if
 * multiple distinct causes (`session-lost`, `open`, `reopen`) queue within the same epoch.
 */
export function createSingleFlightJoinQueue<TResult>(
  hooks: SingleFlightJoinQueueHooks<TResult>,
): SingleFlightJoinQueue<TResult> {
  let nextSeq = 0;
  let inFlight: InFlightJoinEntry<TResult> | null = null;
  const queue: QueuedJoinEntry<TResult>[] = [];

  function removeFromQueue(entry: QueuedJoinEntry<TResult>): void {
    const idx = queue.indexOf(entry);
    if (idx >= 0) {
      queue.splice(idx, 1);
    }
  }

  function findPrecedingPromise(mySeq: number): Promise<TResult> | null {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const candidate = queue[i]!;
      if (candidate.seq < mySeq) {
        return candidate.promise;
      }
    }
    return inFlight !== null ? inFlight.promise : null;
  }

  function runAttempt(cause: JoinCause, epoch: number, seq: number): Promise<TResult> {
    let attemptPromise: Promise<TResult> | null = null;
    attemptPromise = (async (): Promise<TResult> => {
      try {
        return await hooks.startAttempt(cause, epoch);
      } finally {
        if (inFlight !== null && inFlight.promise === attemptPromise) {
          inFlight = null;
        }
      }
    })();
    inFlight = { seq, cause, epoch, promise: attemptPromise };
    return attemptPromise;
  }

  function enqueue(cause: JoinCause): Promise<TResult> {
    const callerEpoch = hooks.getEpoch();

    // Coalesce onto an already-queued compatible entry in the same epoch.
    for (let i = 0; i < queue.length; i += 1) {
      const candidate = queue[i]!;
      if (candidate.epoch === callerEpoch && canCoalesceJoinCause(candidate.cause, cause)) {
        return candidate.promise;
      }
    }

    // When nothing is queued, coalesce onto a compatible in-flight join in the same epoch.
    if (
      queue.length === 0
      && inFlight !== null
      && inFlight.epoch === callerEpoch
      && canCoalesceJoinCause(inFlight.cause, cause)
    ) {
      return inFlight.promise;
    }

    if (inFlight === null && queue.length === 0) {
      return runAttempt(cause, callerEpoch, ++nextSeq);
    }

    const mySeq = ++nextSeq;
    const initialPrior = findPrecedingPromise(mySeq);
    const entry: QueuedJoinEntry<TResult> = {
      seq: mySeq,
      cause,
      epoch: callerEpoch,
      promise: null as unknown as Promise<TResult>,
    };

    const waitThenJoin = (async (): Promise<TResult> => {
      try {
        let prior = initialPrior;
        // Wait only on preceding work (`seq < mySeq`) or an active in-flight join, so the wait-for
        // graph is strictly ordered by `seq` and cannot deadlock even within a single epoch.
        while (prior !== null) {
          await prior.then(() => undefined, () => undefined);
          if (hooks.isCancelled(callerEpoch)) {
            return hooks.cancelledResult;
          }
          if (
            inFlight !== null
            && inFlight.epoch === callerEpoch
            && canCoalesceJoinCause(inFlight.cause, cause)
          ) {
            return await inFlight.promise;
          }
          prior = findPrecedingPromise(mySeq);
        }
        if (hooks.isCancelled(callerEpoch)) {
          return hooks.cancelledResult;
        }
        removeFromQueue(entry);
        return await runAttempt(cause, callerEpoch, mySeq);
      } finally {
        removeFromQueue(entry);
      }
    })();

    entry.promise = waitThenJoin;
    queue.push(entry);
    return waitThenJoin;
  }

  return {
    enqueue,
    isBusy: () => inFlight !== null || queue.length > 0,
  };
}

/**
 * Shared connection state machine for all three runtimes (contract sections 5, 6.1, 7.1 and 7.2).
 *
 * The connection owns status transitions, single-flight join coalescing, contract verification,
 * event-stream reconnection, ticket-401 single retry, wake handling and teardown.
 */
export const createConnection: CreateConnection = (
  transport: ConnectionTransport,
  options: CreateConnectionOptions,
): ManagedConnection => {
  const wire = bindTransport(transport);
  const timers = options.timers ?? defaultTimers();
  const requiredMinor = options.requiredMinor ?? REQUIRED_API_MINOR;
  const baseMs = Math.max(0, options.reconnect?.baseMs ?? DEFAULT_RECONNECT_BASE_MS);
  const maxMs = Math.max(baseMs, options.reconnect?.maxMs ?? DEFAULT_RECONNECT_MAX_MS);

  // Read the persisted `closed` flag once on creation (transport.ts, ClosedFlag).
  let closedFlagValue = wire.readClosedFlag();

  const status = createSlotValue<ConnectionStatus>(closedFlagValue ? "closed" : "connecting");
  const contract = createSlotValue<ApiContractInfo | null>(null);
  // Home servers (`join === null`) start with `full`; paired servers wait for `join` (section 7.1).
  const access = createSlotValue<"full" | "monitoring" | null>(wire.hasJoin ? null : "full");

  let disposed = false;
  // Incremented on every halted transition and on dispose so stale pre-halt async completions become no-ops.
  let lifecycleEpoch = 0;
  let inFlightProbe: Promise<ContractProbeOutcome> | null = null;
  let inFlightProbeEpoch = -1;
  let inFlightRecovery: Promise<void> | null = null;
  let inFlightIncompatibleRecheck: Promise<void> | null = null;
  let joinGeneration = 0;
  let reconnectTimer: unknown = null;
  let hasReconnectTimer = false;
  let reconnectDelayMs = baseMs;
  let needsJoinOnReconnect = false;
  // Preserves `"open"` or `"reopen"` across temporary `unreachable` retries until a join succeeds.
  let pendingReconnectJoinCause: JoinCause = "session-lost";

  const eventSubscribers = new Set<EventSubscriber>();
  const activeSockets = new Set<SocketLike>();

  // Shared single `"events"` WebSocket hub for all `connection.events()` handles on this server connection.
  let eventsSocket: SocketLike | null = null;
  let eventsOpening = false;
  let eventsOpenAttempt = 0;
  let eventsRetryTimer: unknown = null;
  let hasEventsRetryTimer = false;
  let eventsRetryDelayMs = baseMs;
  let eventsAuthRetried = false;
  let eventsHeartbeatSeen = false;
  // Cache only the latest `presence:devices` payload for the currently open socket so subscribers
  // attaching after the socket already opened do not miss the initial device list.
  // Never caches cursor or click frames; cleared on every close/reopen.
  let lastPresenceDevicesData: string | null = null;
  let eventsFrameSeq = 0;
  let eventsLastFrameWallAt = 0;
  let eventsFreshnessTimer: unknown = null;
  let hasEventsFreshnessTimer = false;
  let eventsFreshnessDueWallAt = 0;
  let eventsFreshnessArmedSeq = 0;

  function clearReconnectTimer(): void {
    if (!hasReconnectTimer) return;
    hasReconnectTimer = false;
    const handle = reconnectTimer;
    reconnectTimer = null;
    timers.clearTimeout(handle);
  }

  function pruneClosedSockets(): void {
    for (const sock of [...activeSockets]) {
      if (sock.readyState === 3) {
        activeSockets.delete(sock);
      }
    }
  }

  function trackSocket(sock: SocketLike): void {
    pruneClosedSockets();
    if (sock.readyState === 3) {
      return;
    }
    activeSockets.add(sock);
    const untrack = (): void => {
      activeSockets.delete(sock);
    };
    // Evict closed sockets immediately without wrapping/replacing the socket object identity.
    const origClose = sock.close;
    if (typeof origClose === "function") {
      try {
        sock.close = (code?: number, reason?: string) => {
          untrack();
          origClose.call(sock, code, reason);
        };
      } catch {
        // Read-only socket; pruned on next open or teardown.
      }
    }
    const desc = Object.getOwnPropertyDescriptor(sock, "onclose");
    if (desc && desc.configurable && desc.get && desc.set) {
      try {
        let userHandler: SocketLike["onclose"] = desc.get.call(sock) as SocketLike["onclose"];
        Object.defineProperty(sock, "onclose", {
          configurable: true,
          enumerable: desc.enumerable ?? true,
          get() {
            return userHandler;
          },
          set(handler: SocketLike["onclose"]) {
            userHandler = handler;
            if (handler === null) {
              desc.set!.call(sock, null);
              if (sock.readyState === 3) untrack();
              return;
            }
            desc.set!.call(sock, (event: { readonly code: number; readonly reason: string }) => {
              untrack();
              handler(event);
            });
          },
        });
      } catch {
        // Non-configurable property; pruned on next open or teardown.
      }
    }
  }

  function closeSocketQuietly(sock: SocketLike): void {
    if (sock.readyState === 0 || sock.readyState === 1) {
      try {
        sock.close(1000, "connection_closed");
      } catch {
        // Ignore teardown errors from already-closing sockets.
      }
    }
  }

  function clearEventsRetry(): void {
    if (!hasEventsRetryTimer) return;
    hasEventsRetryTimer = false;
    const handle = eventsRetryTimer;
    eventsRetryTimer = null;
    timers.clearTimeout(handle);
  }

  function clearEventsFreshness(): void {
    if (!hasEventsFreshnessTimer) return;
    hasEventsFreshnessTimer = false;
    const handle = eventsFreshnessTimer;
    eventsFreshnessTimer = null;
    timers.clearTimeout(handle);
  }

  function setEventSubscribersState(next: "connecting" | "open"): void {
    for (const subscriber of [...eventSubscribers]) {
      if (!subscriber.closed) {
        subscriber.state.set(next);
      }
    }
  }

  function closeEventsUpstream(): void {
    eventsOpenAttempt += 1;
    eventsOpening = false;
    clearEventsFreshness();
    eventsHeartbeatSeen = false;
    lastPresenceDevicesData = null;
    if (eventsSocket === null) return;
    const active = eventsSocket;
    eventsSocket = null;
    active.onmessage = null;
    active.onclose = null;
    active.onerror = null;
    closeSocketQuietly(active);
  }

  function suspendEventsHub(): void {
    clearEventsRetry();
    closeEventsUpstream();
    eventsRetryDelayMs = baseMs;
    eventsAuthRetried = false;
    setEventSubscribersState("connecting");
  }

  function disposeEventsHub(): void {
    clearEventsRetry();
    closeEventsUpstream();
    for (const subscriber of [...eventSubscribers]) {
      subscriber.closed = true;
      subscriber.listenersByEvent.clear();
      subscriber.state.set("closed");
    }
    eventSubscribers.clear();
  }

  /**
   * Pause transports on halted states (`closed`, `unauthorized`, `incompatible`).
   * Event stream handles release only their upstream `"events"` WebSocket and survive until the connection returns to `open`;
   * other sockets close so callers re-open them on `open` (connection-lifetime decision).
   */
  function suspendTransports(): void {
    clearReconnectTimer();
    suspendEventsHub();
    for (const sock of [...activeSockets]) {
      closeSocketQuietly(sock);
    }
    activeSockets.clear();
  }

  /** Permanently tear down every stream, socket and timer on `dispose()`. */
  function disposeAllTransports(): void {
    clearReconnectTimer();
    disposeEventsHub();
    for (const sock of [...activeSockets]) {
      closeSocketQuietly(sock);
    }
    activeSockets.clear();
  }

  function transitionToClosed(): void {
    if (disposed) return;
    lifecycleEpoch += 1;
    pendingReconnectJoinCause = "session-lost";
    closedFlagValue = true;
    wire.writeClosedFlag(true);
    status.set("closed");
    suspendTransports();
  }

  function transitionToUnauthorized(): void {
    if (disposed) return;
    lifecycleEpoch += 1;
    pendingReconnectJoinCause = "session-lost";
    status.set("unauthorized");
    suspendTransports();
  }

  function transitionToIncompatible(): void {
    if (disposed) return;
    lifecycleEpoch += 1;
    pendingReconnectJoinCause = "session-lost";
    status.set("incompatible");
    suspendTransports();
  }

  function scheduleReconnect(delayOverrideMs: number | null, requireJoin: boolean): void {
    if (disposed || isHaltedStatus(status.get())) return;
    if (requireJoin) needsJoinOnReconnect = true;
    status.set("reconnecting");

    // A server's Retry-After overrides both reconnect bounds and any shorter pending timer (section 7.1).
    if (delayOverrideMs !== null) {
      clearReconnectTimer();
      const delay = Math.max(0, delayOverrideMs);
      hasReconnectTimer = true;
      reconnectTimer = timers.setTimeout(() => {
        hasReconnectTimer = false;
        reconnectTimer = null;
        if (disposed || status.get() !== "reconnecting") return;
        void runRecoveryAttempt();
      }, delay);
      return;
    }

    if (hasReconnectTimer) return;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(maxMs, Math.max(baseMs, reconnectDelayMs * 2));
    hasReconnectTimer = true;
    reconnectTimer = timers.setTimeout(() => {
      hasReconnectTimer = false;
      reconnectTimer = null;
      if (disposed || status.get() !== "reconnecting") return;
      void runRecoveryAttempt();
    }, delay);
  }

  function joinCausePriority(cause: JoinCause): number {
    if (cause === "reopen") return 2;
    if (cause === "open") return 1;
    return 0;
  }

  function preserveStrongerReconnectJoinCause(cause: JoinCause): void {
    if (joinCausePriority(cause) > joinCausePriority(pendingReconnectJoinCause)) {
      pendingReconnectJoinCause = cause;
    }
  }

  async function runJoinAttempt(attemptCause: JoinCause, attemptEpoch: number): Promise<JoinAttemptOutcome> {
    try {
      const outcome = await wire.join(attemptCause);
      if (disposed || attemptEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) {
        return "reconnecting";
      }

      if (outcome.kind === "joined") {
        access.set(outcome.access);
        joinGeneration += 1;
        // Only a `"reopen"` join actually sent to the runtime lifts `closedFlag` (transport.ts).
        if (attemptCause === "reopen") {
          pendingReconnectJoinCause = "session-lost";
          closedFlagValue = false;
          wire.writeClosedFlag(false);
        } else if (attemptCause === "open" && pendingReconnectJoinCause === "open") {
          pendingReconnectJoinCause = "session-lost";
        }
        reconnectDelayMs = baseMs;
        return "ok";
      }
      if (outcome.kind === "pairing-needed") {
        transitionToUnauthorized();
        return "unauthorized";
      }
      if (outcome.kind === "ended") {
        transitionToClosed();
        return "closed";
      }
      preserveStrongerReconnectJoinCause(attemptCause);
      scheduleReconnect(outcome.retryAfterMs, true);
      return "reconnecting";
    } catch (error) {
      if (disposed || attemptEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) {
        return "reconnecting";
      }
      if (classifyTransportError(error) === "pairing-needed") {
        transitionToUnauthorized();
        return "unauthorized";
      }
      preserveStrongerReconnectJoinCause(attemptCause);
      scheduleReconnect(null, true);
      return "reconnecting";
    }
  }

  const joinQueue = createSingleFlightJoinQueue<JoinAttemptOutcome>({
    getEpoch: () => lifecycleEpoch,
    isCancelled: (callerEpoch) => disposed || callerEpoch !== lifecycleEpoch || isHaltedStatus(status.get()),
    cancelledResult: "reconnecting",
    startAttempt: runJoinAttempt,
  });

  /**
   * Single-flight join: concurrent 401s share one `transport.join(cause)` call, and `transport.join`
   * is never invoked concurrently (section 7.1, transport.ts).
   * `"open"` and `"reopen"` never coalesce onto an active join with a different cause or earlier
   * lifecycle epoch; they queue in sequence order, wait only for earlier entries/in-flight work,
   * re-check state, then send their own join.
   * A `joined` answer with `access: null` leaves `access` null (never upgraded to `full`).
   * `closedFlag.set(false)` is written only when a `"reopen"` join itself succeeds.
   */
  function performJoin(cause: JoinCause): Promise<JoinAttemptOutcome> {
    if (!wire.hasJoin) return Promise.resolve("reconnecting");
    return joinQueue.enqueue(cause);
  }

  /**
   * Single `GET /api/v1/contract` check used on open, after a transport drop, and on `wake` (sections 5 and 7.1).
   * Never used for periodic polling.
   */
  async function probeContract(allowSilentJoin: boolean): Promise<ContractProbeOutcome> {
    const probeEpoch = lifecycleEpoch;
    if (disposed || isHaltedStatus(status.get())) return "stop";

    let response: Response;
    try {
      response = await wire.request(API_CONTRACT_PATH, { method: "GET" });
    } catch (error) {
      if (disposed || probeEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return "stop";
      if (classifyTransportError(error) === "pairing-needed") {
        transitionToUnauthorized();
        return "stop";
      }
      scheduleReconnect(null, false);
      return "wait-reconnect";
    }

    if (disposed || probeEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return "stop";

    if (response.status === 200) {
      const info = parseApiContractInfo(await readClonedJson(response));
      if (disposed || probeEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return "stop";
      if (info === null) {
        // An unparseable 200 (e.g. proxy or captive portal HTML) is treated as unreachable, not incompatible (section 5).
        scheduleReconnect(null, false);
        return "wait-reconnect";
      }
      if (judgeApiContract(info, requiredMinor) !== "compatible") {
        contract.set(info);
        transitionToIncompatible();
        return "stop";
      }
      contract.set(info);
      if (pendingReconnectJoinCause === "reopen" && !wire.hasJoin) {
        pendingReconnectJoinCause = "session-lost";
        closedFlagValue = false;
        wire.writeClosedFlag(false);
      }
      clearReconnectTimer();
      reconnectDelayMs = baseMs;
      needsJoinOnReconnect = false;
      status.set("open");
      return "reopen-transport";
    }

    if (response.status === 404) {
      contract.set(null);
      transitionToIncompatible();
      return "stop";
    }

    if (response.status === 401) {
      const body = await readClonedJson(response);
      if (disposed || probeEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return "stop";
      if (hasSessionEndReason(body)) {
        transitionToClosed();
        return "stop";
      }
      if (!wire.hasJoin) {
        scheduleReconnect(null, false);
        return "wait-reconnect";
      }
      if (!allowSilentJoin) {
        // A 401 right after a join is not answered with another join (section 7.1).
        scheduleReconnect(null, true);
        return "wait-reconnect";
      }
      const joined = await performJoin("session-lost");
      if (joined === "ok" && !disposed && probeEpoch === lifecycleEpoch && !isHaltedStatus(status.get())) {
        return await probeContract(false);
      }
      return joined === "reconnecting" ? "wait-reconnect" : "stop";
    }

    if (response.status === 429 || response.status === 503) {
      scheduleReconnect(parseRetryAfterMs(response), false);
      return "wait-reconnect";
    }

    scheduleReconnect(null, false);
    return "wait-reconnect";
  }

  /** Coalesce concurrent transport-drop and wake probes into one `GET /api/v1/contract` (section 7.1). */
  function probeAfterTransportDrop(): Promise<ContractProbeOutcome> {
    const probeEpoch = lifecycleEpoch;
    if (inFlightProbe !== null && inFlightProbeEpoch === probeEpoch) return inFlightProbe;
    const probePromise = probeContract(wire.hasJoin).finally(() => {
      if (inFlightProbe === probePromise) {
        inFlightProbe = null;
        inFlightProbeEpoch = -1;
      }
    });
    inFlightProbe = probePromise;
    inFlightProbeEpoch = probeEpoch;
    return probePromise;
  }

  /** Opening sequence: `join(cause)` (when paired) then `GET /api/v1/contract` (section 7.1). */
  async function openConnection(cause: JoinCause): Promise<void> {
    const openEpoch = lifecycleEpoch;
    if (disposed || isHaltedStatus(status.get())) return;
    if (wire.hasJoin) {
      const joined = await performJoin(cause);
      if (joined !== "ok" || disposed || openEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return;
    }
    await probeContract(false);
  }

  function runRecoveryAttempt(): Promise<void> {
    if (inFlightRecovery !== null) return inFlightRecovery;
    const recoveryEpoch = lifecycleEpoch;
    const recoveryPromise = (async (): Promise<void> => {
      if (disposed || recoveryEpoch !== lifecycleEpoch || status.get() !== "reconnecting") return;
      if (needsJoinOnReconnect && wire.hasJoin) {
        const joined = await performJoin(pendingReconnectJoinCause);
        if (joined !== "ok" || disposed || recoveryEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return;
        needsJoinOnReconnect = false;
        await probeContract(false);
        return;
      }
      await probeContract(wire.hasJoin);
    })().finally(() => {
      if (inFlightRecovery === recoveryPromise) {
        inFlightRecovery = null;
      }
    });
    inFlightRecovery = recoveryPromise;
    return recoveryPromise;
  }

  async function request(path: string, input?: RequestInit): Promise<Response> {
    // Read before anything waits: this is still the moment the request was made.
    const init = withActor(input);
    const normalized = assertContractPath(path);
    const current = status.get();
    if (disposed) {
      throw new ConnectionHaltedError(options.id, "closed");
    }
    if (isHaltedStatus(current)) {
      throw new ConnectionHaltedError(options.id, current);
    }

    const requestEpoch = lifecycleEpoch;
    const generationBeforeFirst = joinGeneration;
    let first: Response;
    try {
      first = await followRequest(init, wire.request(normalized, init));
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      if (!disposed && requestEpoch === lifecycleEpoch && !isHaltedStatus(status.get())) {
        if (classifyTransportError(error) === "pairing-needed") {
          transitionToUnauthorized();
        } else {
          // One unreachable request does not flip status by itself; let a single coalesced contract probe decide (section 7.1).
          void probeAfterTransportDrop();
        }
      }
      throw error;
    }

    if (first.status !== 401 || disposed || requestEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) {
      if (first.status !== 401 && !disposed && requestEpoch === lifecycleEpoch && status.get() === "reconnecting") {
        // Server answered while reconnecting: trigger recovery immediately instead of waiting out the timer.
        clearReconnectTimer();
        reconnectDelayMs = baseMs;
        void runRecoveryAttempt();
      }
      return first;
    }

    const body = await readClonedJson(first);
    if (disposed || requestEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return first;

    if (hasSessionEndReason(body)) {
      transitionToClosed();
      return first;
    }

    // Home servers have no join; never attempt to rejoin (section 7.1, transport.ts).
    if (!wire.hasJoin) {
      return first;
    }

    // Unreasoned 401: coalesce into one silent join, or reuse a join that already finished while in flight.
    if (joinQueue.isBusy() || joinGeneration === generationBeforeFirst) {
      const joined = await performJoin("session-lost");
      if (joined !== "ok" || disposed || requestEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return first;
    }

    let replayed: Response;
    try {
      replayed = await followRequest(init, wire.request(normalized, init));
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      if (!disposed && requestEpoch === lifecycleEpoch && !isHaltedStatus(status.get())) {
        if (classifyTransportError(error) === "pairing-needed") {
          transitionToUnauthorized();
        } else {
          void probeAfterTransportDrop();
        }
      }
      throw error;
    }

    if (replayed.status === 401 && !disposed && requestEpoch === lifecycleEpoch && !isHaltedStatus(status.get())) {
      const replayBody = await readClonedJson(replayed);
      if (disposed || requestEpoch !== lifecycleEpoch || isHaltedStatus(status.get())) return replayed;
      if (hasSessionEndReason(replayBody)) {
        transitionToClosed();
      } else {
        // A 401 right after a join is not answered with another join (section 7.1).
        scheduleReconnect(null, true);
      }
    } else if (replayed.status !== 401 && !disposed && requestEpoch === lifecycleEpoch && status.get() === "reconnecting") {
      clearReconnectTimer();
      reconnectDelayMs = baseMs;
      void runRecoveryAttempt();
    }

    return replayed;
  }

  /**
   * Event-driven single contract re-check while `incompatible` (triggered by `wake` or `reopen`).
   * Unless the server still answers 404 or an incompatible version, opens again from the start so an updated
   * server that restarted (losing old sessions) gets a fresh `join("open")` and `access` level.
   * Transient errors leave the connection `incompatible` without starting reconnect timers.
   */
  function recheckIncompatible(): Promise<void> {
    if (inFlightIncompatibleRecheck !== null) return inFlightIncompatibleRecheck;
    inFlightIncompatibleRecheck = (async (): Promise<void> => {
      if (disposed || status.get() !== "incompatible") return;

      let response: Response;
      try {
        response = await wire.request(API_CONTRACT_PATH, { method: "GET" });
      } catch (error) {
        if (disposed || status.get() !== "incompatible") return;
        if (classifyTransportError(error) === "pairing-needed") {
          transitionToUnauthorized();
        }
        return;
      }

      if (disposed || status.get() !== "incompatible") return;

      if (response.status === 404) {
        contract.set(null);
        return;
      }

      if (response.status === 200) {
        const info = parseApiContractInfo(await readClonedJson(response));
        if (disposed || status.get() !== "incompatible") return;
        if (info === null) return;
        if (judgeApiContract(info, requiredMinor) !== "compatible") {
          contract.set(info);
          return;
        }
        if (!wire.hasJoin) {
          contract.set(info);
          clearReconnectTimer();
          reconnectDelayMs = baseMs;
          needsJoinOnReconnect = false;
          status.set("open");
          return;
        }
        clearReconnectTimer();
        reconnectDelayMs = baseMs;
        needsJoinOnReconnect = false;
        pendingReconnectJoinCause = "open";
        status.set("connecting");
        void openConnection("open");
        return;
      }

      if (response.status === 401) {
        const body = await readClonedJson(response);
        if (disposed || status.get() !== "incompatible") return;
        if (hasSessionEndReason(body)) {
          transitionToClosed();
          return;
        }
        clearReconnectTimer();
        reconnectDelayMs = baseMs;
        needsJoinOnReconnect = false;
        pendingReconnectJoinCause = "open";
        status.set("connecting");
        void openConnection("open");
      }
      // 429/503/5xx stay `incompatible` with no reconnect timer; next wake or reopen tries again.
    })().finally(() => {
      inFlightIncompatibleRecheck = null;
    });
    return inFlightIncompatibleRecheck;
  }

  function createClosedEventStream(): ServerEventStream {
    // Only returned after `dispose()`, when the connection will never open again.
    const state = createSlotValue<"connecting" | "open" | "closed">("closed");
    return {
      state,
      on: () => () => undefined,
      sendPresence: () => false,
      close: () => undefined,
    };
  }

  function scheduleEventsFreshnessCheck(
    delayMs: number,
    settled: boolean,
    armedSeq: number,
    expectedSocket: SocketLike,
  ): void {
    if (disposed || eventsSocket !== expectedSocket || eventSubscribers.size === 0) return;
    clearEventsFreshness();
    eventsFreshnessArmedSeq = armedSeq;
    eventsFreshnessDueWallAt = Date.now() + delayMs;
    hasEventsFreshnessTimer = true;
    eventsFreshnessTimer = timers.setTimeout(() => {
      hasEventsFreshnessTimer = false;
      eventsFreshnessTimer = null;
      if (disposed || eventsSocket !== expectedSocket || !eventsHeartbeatSeen || eventSubscribers.size === 0) return;

      // Any frame received since this check was armed keeps the stream alive.
      if (eventsFrameSeq !== eventsFreshnessArmedSeq) {
        const wallSilentMs = Math.max(0, Date.now() - eventsLastFrameWallAt);
        if (wallSilentMs < STREAM_STALE_AFTER_MS) {
          scheduleEventsFreshnessCheck(STREAM_STALE_AFTER_MS - wallSilentMs, false, eventsFrameSeq, expectedSocket);
          return;
        }
      }

      // A timer firing late (sleep or hidden-tab throttling) gets one grace window for buffered frames.
      if (!settled && Date.now() - eventsFreshnessDueWallAt > STREAM_FRESHNESS_GRACE_MS) {
        scheduleEventsFreshnessCheck(STREAM_FRESHNESS_GRACE_MS, true, eventsFrameSeq, expectedSocket);
        return;
      }

      // Silent past threshold: drop through the exact same single path as socket close.
      handleEventsDrop(expectedSocket, false);
    }, delayMs);
  }

  function handleEventsDrop(droppedSocket: SocketLike | null, authRetryImmediate: boolean): void {
    if (disposed || eventSubscribers.size === 0) return;
    if (droppedSocket !== null && eventsSocket !== droppedSocket) return;
    closeEventsUpstream();
    setEventSubscribersState("connecting");
    const dropAttempt = eventsOpenAttempt;
    void probeAfterTransportDrop().then((outcome) => {
      if (disposed || eventSubscribers.size === 0 || dropAttempt !== eventsOpenAttempt) return;
      if (outcome === "stop") {
        suspendEventsHub();
        return;
      }
      if (outcome === "reopen-transport") {
        if (authRetryImmediate && !eventsAuthRetried) {
          eventsAuthRetried = true;
          openEventsUpstream();
          return;
        }
        const delay = eventsRetryDelayMs;
        eventsRetryDelayMs = Math.min(maxMs, Math.max(baseMs, eventsRetryDelayMs * 2));
        clearEventsRetry();
        hasEventsRetryTimer = true;
        eventsRetryTimer = timers.setTimeout(() => {
          hasEventsRetryTimer = false;
          eventsRetryTimer = null;
          openEventsUpstream();
        }, delay);
      }
      // When outcome is "wait-reconnect", the status subscription reopens the shared WS on `open`.
    });
  }

  function openEventsUpstream(): void {
    if (disposed || eventSubscribers.size === 0 || eventsSocket !== null || eventsOpening) return;
    if (status.get() !== "open") {
      clearEventsRetry();
      closeEventsUpstream();
      setEventSubscribersState("connecting");
      return;
    }

    clearEventsRetry();
    const attempt = ++eventsOpenAttempt;
    eventsOpening = true;
    setEventSubscribersState("connecting");

    void wire.openSocket("events", {}).then(
      (opened) => {
        if (disposed || attempt !== eventsOpenAttempt || eventSubscribers.size === 0 || status.get() !== "open") {
          closeSocketQuietly(opened.socket);
          return;
        }
        eventsOpening = false;
        eventsSocket = opened.socket;
        eventsRetryDelayMs = baseMs;
        eventsAuthRetried = false;
        eventsHeartbeatSeen = false;
        eventsFrameSeq = 0;
        eventsLastFrameWallAt = Date.now();
        setEventSubscribersState("open");

        opened.socket.onmessage = (event) => {
          if (disposed || eventsSocket !== opened.socket || typeof event.data !== "string") return;
          const parsed = parseConsoleEventFrame(event.data);
          if (parsed === null) return;
          eventsFrameSeq += 1;
          eventsLastFrameWallAt = Date.now();
          if (parsed.event === "heartbeat") {
            eventsHeartbeatSeen = true;
            scheduleEventsFreshnessCheck(STREAM_STALE_AFTER_MS, false, eventsFrameSeq, opened.socket);
          } else if (parsed.event === PRESENCE_EVENTS.devices) {
            lastPresenceDevicesData = parsed.data;
          }
          for (const subscriber of [...eventSubscribers]) {
            if (subscriber.closed) continue;
            const set = subscriber.listenersByEvent.get(parsed.event);
            if (!set) continue;
            for (const listener of [...set]) {
              if (!subscriber.closed) listener(parsed.data);
            }
          }
        };

        opened.socket.onclose = () => {
          handleEventsDrop(opened.socket, false);
        };

        opened.socket.onerror = () => {
          // Wait for `onclose`, or drop if socket already transitioned to closing/closed without emitting close.
          if (opened.socket.readyState >= 2) {
            handleEventsDrop(opened.socket, false);
          }
        };
      },
      (error) => {
        if (disposed || attempt !== eventsOpenAttempt || eventSubscribers.size === 0) return;
        eventsOpening = false;
        handleEventsDrop(null, isTicketUnauthorizedError(error));
      },
    );
  }

  status.subscribe(() => {
    if (disposed) return;
    const next = status.get();
    if (isHaltedStatus(next)) {
      suspendEventsHub();
    } else if (next === "open" && eventSubscribers.size > 0 && eventsSocket === null && !eventsOpening && !hasEventsRetryTimer) {
      eventsRetryDelayMs = baseMs;
      eventsAuthRetried = false;
      openEventsUpstream();
    }
  });

  function events(): ServerEventStream {
    if (disposed) {
      return createClosedEventStream();
    }

    const streamState = createSlotValue<"connecting" | "open" | "closed">(
      eventsSocket !== null ? "open" : "connecting",
    );
    const subscriber: EventSubscriber = {
      state: streamState,
      listenersByEvent: new Map(),
      closed: false,
    };
    eventSubscribers.add(subscriber);

    if (eventsSocket === null && !eventsOpening && !hasEventsRetryTimer && status.get() === "open") {
      openEventsUpstream();
    }

    const closeStream = (): void => {
      if (subscriber.closed) return;
      subscriber.closed = true;
      subscriber.listenersByEvent.clear();
      eventSubscribers.delete(subscriber);
      streamState.set("closed");
      if (eventSubscribers.size === 0) {
        clearEventsRetry();
        closeEventsUpstream();
        eventsRetryDelayMs = baseMs;
        eventsAuthRetried = false;
      }
    };

    return {
      state: streamState,
      on(event: string, listener: (data: string) => void): () => void {
        if (subscriber.closed) return () => undefined;
        let set = subscriber.listenersByEvent.get(event);
        if (!set) {
          set = new Set();
          subscriber.listenersByEvent.set(event, set);
        }
        set.add(listener);
        if (event === PRESENCE_EVENTS.devices && eventsSocket !== null && lastPresenceDevicesData !== null) {
          const cached = lastPresenceDevicesData;
          listener(cached);
        }
        return () => {
          set?.delete(listener);
        };
      },
      sendPresence(frame: PresenceClientFrame): boolean {
        if (disposed || subscriber.closed || eventsSocket === null || eventsSocket.readyState !== 1) {
          return false;
        }
        let sanitized: unknown = null;
        if (frame.event === PRESENCE_EVENTS.activity) {
          const parsed = parsePresenceActivityClientPayload(frame.data);
          if (parsed.status !== "apply") return false;
          sanitized = parsed.data;
        } else if (frame.event === PRESENCE_EVENTS.cursor) {
          const parsed = parsePresenceCursorClientPayload(frame.data);
          if (parsed.status !== "apply") return false;
          sanitized = parsed.data;
        } else if (frame.event === PRESENCE_EVENTS.click) {
          const parsed = parsePresenceClickClientPayload(frame.data);
          if (parsed.status !== "apply") return false;
          sanitized = parsed.data;
        } else {
          return false;
        }
        let encoded: string;
        try {
          encoded = encodeConsoleEventFrame(frame.event, sanitized);
        } catch {
          return false;
        }
        // The validated v1 client envelope contains only ASCII identifiers, enums and numbers.
        if (encoded.length > EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES) {
          return false;
        }
        try {
          eventsSocket.send(encoded);
          return true;
        } catch {
          return false;
        }
      },
      offerConsoleWindow({ usedAt, visible }): boolean {
        if (disposed || subscriber.closed || eventsSocket === null || eventsSocket.readyState !== 1) return false;
        try {
          eventsSocket.send(encodeConsoleEventFrame(CONSOLE_USE_WINDOW_FRAME, { usedAt, visible }));
          return true;
        } catch { return false; }
      },
      close: closeStream,
    };
  }

  async function attemptOpenSocket(
    socketKind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ): Promise<OpenedSocket> {
    const opened = await wire.openSocket(socketKind, fields);
    const afterStatus = status.get();
    if (disposed || isHaltedStatus(afterStatus)) {
      closeSocketQuietly(opened.socket);
      throw createSocketOpenError("unavailable", disposed ? "closed" : afterStatus);
    }
    trackSocket(opened.socket);
    return opened;
  }

  // A socket 1006 close alone does not trigger a contract check: a stream drop or the next socket open reads the reason.
  async function socket(
    socketKind: SocketKind,
    fields: Readonly<Record<string, string>>,
  ): Promise<OpenedSocket> {
    const current = status.get();
    if (disposed) {
      throw createSocketOpenError("unavailable", "closed");
    }
    if (isHaltedStatus(current)) {
      throw createSocketOpenError("unavailable", current);
    }

    try {
      return await attemptOpenSocket(socketKind, fields);
    } catch (error) {
      // Ticket 401 arrives as `unreachable` with code `"unauthorized"` (section 7.2, transport.ts).
      if (!isTicketUnauthorizedError(error)) {
        throw isSocketOpenError(error) ? error : createSocketOpenError("unreachable", null);
      }

      const outcome = await probeAfterTransportDrop();
      const afterProbeStatus = status.get();
      if (disposed || isHaltedStatus(afterProbeStatus)) {
        throw createSocketOpenError("unavailable", disposed ? "closed" : afterProbeStatus);
      }
      if (outcome !== "reopen-transport") {
        throw error;
      }

      // Retry once after contract + join succeeded; if it still fails, pass the error to the screen.
      try {
        return await attemptOpenSocket(socketKind, fields);
      } catch (retryError) {
        throw isSocketOpenError(retryError) ? retryError : createSocketOpenError("unreachable", null);
      }
    }
  }

  function mediaUrl(path: string): string {
    return wire.mediaUrl(assertContractPath(path));
  }

  function reopen(): void {
    if (disposed) return;
    const current = status.get();
    if (current === "incompatible") {
      void recheckIncompatible();
      return;
    }
    if (current !== "closed") return;
    clearReconnectTimer();
    reconnectDelayMs = baseMs;
    needsJoinOnReconnect = false;
    pendingReconnectJoinCause = "reopen";
    status.set("connecting");
    void openConnection("reopen");
  }

  function paired(): void {
    if (disposed || status.get() !== "unauthorized") return;
    clearReconnectTimer();
    reconnectDelayMs = baseMs;
    needsJoinOnReconnect = false;
    pendingReconnectJoinCause = "open";
    status.set("connecting");
    void openConnection("open");
  }

  function wake(_reason: "online" | "resume"): void {
    if (disposed) return;
    const current = status.get();
    if (current === "incompatible") {
      void recheckIncompatible();
      return;
    }
    if (isHaltedStatus(current) || current === "connecting") return;

    if (current === "reconnecting") {
      clearReconnectTimer();
      reconnectDelayMs = baseMs;
      void runRecoveryAttempt();
      return;
    }

    // While `open`, both sleep (`resume`) and interface changes (`online`) can silently strand the events socket.
    // Drop the open events socket, check liveness with one coalesced contract probe, and reopen it if still open.
    pruneClosedSockets();
    const probeAlreadyInFlight = inFlightProbe !== null && inFlightProbeEpoch === lifecycleEpoch;
    if (!probeAlreadyInFlight && eventSubscribers.size > 0) {
      suspendEventsHub();
    }
    void probeAfterTransportDrop().then((outcome) => {
      if (disposed || outcome !== "reopen-transport" || status.get() !== "open") return;
      if (eventSubscribers.size > 0 && eventsSocket === null && !eventsOpening) {
        eventsRetryDelayMs = baseMs;
        eventsAuthRetried = false;
        openEventsUpstream();
      }
    });
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    lifecycleEpoch += 1;
    disposeAllTransports();
  }

  if (!closedFlagValue) {
    pendingReconnectJoinCause = "open";
    void openConnection("open");
  }

  return {
    id: options.id,
    ...(options.machineId !== undefined ? { machineId: options.machineId } : {}),
    ...(options.fleetId !== undefined ? { fleetId: options.fleetId } : {}),
    kind: options.kind,
    accessPath: options.accessPath,
    label: options.label,
    detail: options.detail,
    mark: options.mark,
    status,
    contract,
    access,
    request,
    events,
    socket,
    mediaUrl,
    reopen,
    wake,
    paired,
    dispose,
  };
};
