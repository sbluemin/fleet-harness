// Reusable scripted fake `ConnectionTransport` and deterministic timers for connection tests
// across `fleet-screen`, `fleet-web`, `fleet-desktop` and `fleet-mobile`.
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, API_CONTRACT_PATH, type ApiContractInfo } from "@fleet-console/protocol/api/contract";

import type { OpenedSocket, SocketLike } from "../slots/index.js";
import type {
  ClosedFlag,
  ConnectionTransport,
  JoinCause,
  JoinOutcome,
  TransportEventStream,
} from "./transport.js";

export const DEFAULT_CONNECTION_TEST_CONTRACT: ApiContractInfo = {
  contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
  server: { id: "srv-test-1", version: "1.324.0" },
  capabilities: ["browser"],
};

export function createJsonResponse(
  body: unknown,
  status = 200,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export async function flushMicrotasks(turns = 32): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

export interface FakeClosedFlag extends ClosedFlag {
  readonly value: boolean;
  readonly getCalls: number;
  readonly writes: readonly boolean[];
}

export function createFakeClosedFlag(initial = false): FakeClosedFlag {
  let current = initial;
  let getCalls = 0;
  const writes: boolean[] = [];
  return {
    get value() { return current; },
    get getCalls() { return getCalls; },
    writes,
    get(): boolean {
      getCalls += 1;
      return current;
    },
    set(closed: boolean): void {
      current = closed;
      writes.push(closed);
    },
  };
}

export interface FakeConnectionTimers {
  readonly timers: {
    setTimeout(handler: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  now(): number;
  pendingCount(): number;
  pendingDelays(): readonly number[];
  advanceBy(ms: number): Promise<void>;
  runNext(): Promise<boolean>;
}

interface ScheduledTimer {
  readonly id: number;
  readonly fireAt: number;
  readonly delayMs: number;
  readonly handler: () => void;
}

export function createFakeConnectionTimers(): FakeConnectionTimers {
  let currentTime = 0;
  let nextId = 1;
  const pending = new Map<number, ScheduledTimer>();

  const timers = {
    setTimeout(handler: () => void, ms: number): unknown {
      const id = nextId++;
      const delayMs = Math.max(0, ms);
      pending.set(id, { id, fireAt: currentTime + delayMs, delayMs, handler });
      return id;
    },
    clearTimeout(handle: unknown): void {
      if (typeof handle === "number") {
        pending.delete(handle);
      }
    },
  };

  function pickNext(maxTime: number): ScheduledTimer | null {
    let earliest: ScheduledTimer | null = null;
    for (const entry of pending.values()) {
      if (entry.fireAt > maxTime) continue;
      if (earliest === null || entry.fireAt < earliest.fireAt || (entry.fireAt === earliest.fireAt && entry.id < earliest.id)) {
        earliest = entry;
      }
    }
    return earliest;
  }

  return {
    timers,
    now: () => currentTime,
    pendingCount: () => pending.size,
    pendingDelays: () => [...pending.values()].sort((a, b) => a.fireAt - b.fireAt).map((entry) => entry.delayMs),
    async advanceBy(ms: number): Promise<void> {
      const target = currentTime + Math.max(0, ms);
      while (true) {
        const next = pickNext(target);
        if (next === null) break;
        pending.delete(next.id);
        currentTime = next.fireAt;
        next.handler();
        await flushMicrotasks();
      }
      currentTime = target;
      await flushMicrotasks();
    },
    async runNext(): Promise<boolean> {
      const next = pickNext(Number.POSITIVE_INFINITY);
      if (next === null) return false;
      pending.delete(next.id);
      currentTime = next.fireAt;
      next.handler();
      await flushMicrotasks();
      return true;
    },
  };
}

export interface FakeTransportEventStream extends TransportEventStream {
  readonly path: string;
  readonly closed: boolean;
  readonly closeCalls: number;
  emitOpen(): void;
  emitError(): void;
  emitEvent(event: string, data: string): void;
}

export function createFakeTransportEventStream(path: string): FakeTransportEventStream {
  const listeners = new Map<string, Set<(data: string) => void>>();
  let onopenHandler: (() => void) | null = null;
  let onerrorHandler: (() => void) | null = null;
  let opened = false;
  let openPending = false;
  let errored = false;
  let errorPending = false;
  let closed = false;
  let closeCalls = 0;

  return {
    path,
    get closed() { return closed; },
    get closeCalls() { return closeCalls; },
    get onopen() { return onopenHandler; },
    set onopen(handler) {
      onopenHandler = handler;
      if (handler !== null && openPending && !closed) {
        openPending = false;
        handler();
      }
    },
    get onerror() { return onerrorHandler; },
    set onerror(handler) {
      onerrorHandler = handler;
      if (handler !== null && errorPending && !closed) {
        errorPending = false;
        handler();
      }
    },
    on(event: string, listener: (data: string) => void): () => void {
      if (closed) return () => undefined;
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    close(): void {
      closeCalls += 1;
      if (closed) return;
      closed = true;
      openPending = false;
      errorPending = false;
      onopenHandler = null;
      onerrorHandler = null;
      listeners.clear();
    },
    emitOpen(): void {
      if (closed || opened) return;
      opened = true;
      if (onopenHandler !== null) onopenHandler();
      else openPending = true;
    },
    emitError(): void {
      if (closed || errored) return;
      errored = true;
      if (onerrorHandler !== null) onerrorHandler();
      else errorPending = true;
    },
    emitEvent(event: string, data: string): void {
      if (closed) return;
      const set = listeners.get(event);
      if (!set) return;
      for (const listener of [...set]) {
        listener(data);
      }
    },
  };
}

export interface FakeTransportSocket extends SocketLike {
  readonly sent: Array<string | ArrayBufferLike | ArrayBufferView>;
  readonly closeCalls: Array<{ readonly code?: number; readonly reason?: string }>;
  receive(data: string | ArrayBuffer): void;
  triggerClose(code?: number, reason?: string): void;
  triggerError(): void;
}

export function createFakeTransportSocket(): FakeTransportSocket {
  const sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  const closeCalls: Array<{ readonly code?: number; readonly reason?: string }> = [];
  let readyState: 0 | 1 | 2 | 3 = 1;
  let onmessageHandler: SocketLike["onmessage"] = null;
  let oncloseHandler: SocketLike["onclose"] = null;
  let onerrorHandler: SocketLike["onerror"] = null;
  const pendingMessages: Array<{ readonly data: string | ArrayBuffer }> = [];
  let pendingClose: { readonly code: number; readonly reason: string } | null = null;

  return {
    sent,
    closeCalls,
    get readyState() { return readyState; },
    get onmessage() { return onmessageHandler; },
    set onmessage(handler) {
      onmessageHandler = handler;
      if (handler !== null && pendingMessages.length > 0) {
        const queued = pendingMessages.splice(0, pendingMessages.length);
        for (const frame of queued) {
          if (onmessageHandler !== handler) break;
          handler(frame);
        }
      }
    },
    get onclose() { return oncloseHandler; },
    set onclose(handler) {
      oncloseHandler = handler;
      if (handler !== null && pendingClose !== null) {
        const ev = pendingClose;
        pendingClose = null;
        handler(ev);
      }
    },
    get onerror() { return onerrorHandler; },
    set onerror(handler) { onerrorHandler = handler; },
    send(data) {
      if (readyState !== 1) throw new Error("Socket is not open");
      sent.push(data);
    },
    close(code?: number, reason?: string) {
      closeCalls.push({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
      if (readyState === 3) return;
      readyState = 3;
      const ev = { code: code ?? 1000, reason: reason ?? "" };
      if (oncloseHandler !== null) oncloseHandler(ev);
      else pendingClose = ev;
    },
    receive(data) {
      if (readyState !== 1) return;
      if (onmessageHandler !== null) onmessageHandler({ data });
      else pendingMessages.push({ data });
    },
    triggerClose(code = 1000, reason = "") {
      if (readyState === 3) return;
      readyState = 3;
      const ev = { code, reason };
      if (oncloseHandler !== null) oncloseHandler(ev);
      else pendingClose = ev;
    },
    triggerError() {
      onerrorHandler?.();
    },
  };
}

export type ScriptedRequestStep =
  | Response
  | (() => Response | Promise<Response>);

export type ScriptedJoinStep =
  | JoinOutcome
  | ((cause: JoinCause) => JoinOutcome | Promise<JoinOutcome>);

export type ScriptedSocketStep =
  | OpenedSocket
  | ((kind: "terminal" | "chat", fields: Readonly<Record<string, string>>) => OpenedSocket | Promise<OpenedSocket>);

export interface FakeConnectionTransportOptions {
  /** When true, `transport.join` is `null` (home server). Defaults to false (paired server). */
  readonly home?: boolean;
  readonly initialClosed?: boolean;
  readonly closedFlag?: FakeClosedFlag;
  readonly onRequest?: (path: string, init?: RequestInit) => Response | Promise<Response>;
  readonly onJoin?: (cause: JoinCause) => JoinOutcome | Promise<JoinOutcome>;
  readonly onSocket?: (kind: "terminal" | "chat", fields: Readonly<Record<string, string>>) => OpenedSocket | Promise<OpenedSocket>;
  readonly mediaUrl?: (path: string) => string;
}

export interface FakeConnectionTransport extends ConnectionTransport {
  readonly closedFlag: FakeClosedFlag;
  readonly requests: ReadonlyArray<{ readonly path: string; readonly init?: RequestInit }>;
  readonly joins: ReadonlyArray<{ readonly cause: JoinCause }>;
  readonly eventStreams: readonly FakeTransportEventStream[];
  readonly socketCalls: ReadonlyArray<{ readonly kind: "terminal" | "chat"; readonly fields: Readonly<Record<string, string>> }>;
  readonly openedSockets: readonly FakeTransportSocket[];
  readonly mediaUrlCalls: readonly string[];
  openEventStreams(): readonly FakeTransportEventStream[];
  enqueueRequest(step: ScriptedRequestStep): void;
  enqueueRequestFor(path: string, step: ScriptedRequestStep): void;
  enqueueJoin(step: ScriptedJoinStep): void;
  enqueueSocket(step: ScriptedSocketStep): void;
}

export function createFakeConnectionTransport(
  options: FakeConnectionTransportOptions = {},
): FakeConnectionTransport {
  const closedFlag = options.closedFlag ?? createFakeClosedFlag(options.initialClosed ?? false);
  const requests: Array<{ readonly path: string; readonly init?: RequestInit }> = [];
  const joins: Array<{ readonly cause: JoinCause }> = [];
  const eventStreams: FakeTransportEventStream[] = [];
  const socketCalls: Array<{ readonly kind: "terminal" | "chat"; readonly fields: Readonly<Record<string, string>> }> = [];
  const openedSockets: FakeTransportSocket[] = [];
  const mediaUrlCalls: string[] = [];

  const requestQueue: ScriptedRequestStep[] = [];
  const requestQueuesByPath = new Map<string, ScriptedRequestStep[]>();
  const joinQueue: ScriptedJoinStep[] = [];
  const socketQueue: ScriptedSocketStep[] = [];

  const defaultRequest = options.onRequest ?? ((path: string) => {
    if (path === API_CONTRACT_PATH) {
      return createJsonResponse(DEFAULT_CONNECTION_TEST_CONTRACT, 200);
    }
    return createJsonResponse({ ok: true }, 200);
  });

  const defaultJoin = options.onJoin ?? (() => ({ kind: "joined", access: "full" } as const));

  const defaultSocket = options.onSocket ?? ((kind: "terminal" | "chat", fields: Readonly<Record<string, string>>): OpenedSocket => {
    const sock = createFakeTransportSocket();
    openedSockets.push(sock);
    const grant: Readonly<Record<string, string | number>> = kind === "terminal"
      ? {
        role: fields.role === "viewer" ? "viewer" : "control",
        cli: fields.cli ?? "claude",
        commodoreId: fields.commodoreId ?? "cmd-1",
        theaterId: fields.theaterId ?? "th-1",
      }
      : { role: "control" };
    return { socket: sock, grant };
  });

  const joinFn = options.home
    ? null
    : async (cause: JoinCause): Promise<JoinOutcome> => {
      joins.push({ cause });
      const next = joinQueue.shift();
      if (next !== undefined) {
        return typeof next === "function" ? await next(cause) : next;
      }
      return await defaultJoin(cause);
    };

  return {
    closedFlag,
    requests,
    joins,
    eventStreams,
    socketCalls,
    openedSockets,
    mediaUrlCalls,
    openEventStreams: () => eventStreams.filter((stream) => !stream.closed),
    enqueueRequest(step: ScriptedRequestStep): void {
      requestQueue.push(step);
    },
    enqueueRequestFor(path: string, step: ScriptedRequestStep): void {
      let queue = requestQueuesByPath.get(path);
      if (!queue) {
        queue = [];
        requestQueuesByPath.set(path, queue);
      }
      queue.push(step);
    },
    enqueueJoin(step: ScriptedJoinStep): void {
      joinQueue.push(step);
    },
    enqueueSocket(step: ScriptedSocketStep): void {
      socketQueue.push(step);
    },
    async request(path: string, init?: RequestInit): Promise<Response> {
      requests.push(init !== undefined ? { path, init } : { path });
      const pathQueue = requestQueuesByPath.get(path);
      if (pathQueue && pathQueue.length > 0) {
        const step = pathQueue.shift()!;
        return typeof step === "function" ? await step() : step;
      }
      const next = requestQueue.shift();
      if (next !== undefined) {
        return typeof next === "function" ? await next() : next;
      }
      return await defaultRequest(path, init);
    },
    join: joinFn,
    openEvents(path: string): TransportEventStream {
      const stream = createFakeTransportEventStream(path);
      eventStreams.push(stream);
      return stream;
    },
    async openSocket(kind: "terminal" | "chat", fields: Readonly<Record<string, string>>): Promise<OpenedSocket> {
      socketCalls.push({ kind, fields: { ...fields } });
      const next = socketQueue.shift();
      if (next !== undefined) {
        const opened = typeof next === "function" ? await next(kind, fields) : next;
        return opened;
      }
      return await defaultSocket(kind, fields);
    },
    mediaUrl(path: string): string {
      mediaUrlCalls.push(path);
      return options.mediaUrl ? options.mediaUrl(path) : path;
    },
  };
}
