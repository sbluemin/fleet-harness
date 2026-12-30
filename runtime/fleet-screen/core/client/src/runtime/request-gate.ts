import type { ServerEventStream, SlotValue } from "../../../../slots/index.js";

/** 모든 서버를 합친 일반 HTTP 요청 동시 예산 (출처당 6 − 묶음 스트림 1 = 5. 상향 금지). */
export const REQUEST_GATE_TOTAL_BUDGET = 5;
/** 보이지 않는 서버(뒤 부류) GET·HEAD 동시 실행 상한. */
export const REQUEST_GATE_BACKGROUND_LIMIT = 2;
/** 보이는 서버의 진행 중 요청이 0으로 머물러야 첫 화면 구간이 끝나는 시간(ms). */
export const REQUEST_GATE_FIRST_PAINT_QUIET_MS = 150;
/** 첫 화면 구간 무조건 종료 상한(ms, 매달린 요청으로 인한 뒤 부류 기아 방지). */
export const REQUEST_GATE_FIRST_PAINT_MAX_MS = 4_000;

export interface RequestGateOptions {
  readonly totalBudget?: number;
  readonly backgroundLimit?: number;
  readonly firstPaintQuietMs?: number;
  readonly firstPaintMaxMs?: number;
}

export interface DropServerQueueOptions {
  /** 목록 이탈·dispose 때만 아직 열지 않은 지연 `events()`를 닫는다. */
  readonly closeDeferredEvents?: boolean;
}

export interface RequestGate {
  /** 먼저 보낼 서버들. 맨 앞은 함대의 대표이고, 대표가 바뀔 때만 첫 화면 구간을 새로 연다. */
  setFront(connectionIds: readonly string[]): void;
  isFirstPaintActive(): boolean;
  scheduleRequest<T>(
    connectionId: string,
    method: string | undefined,
    signal: AbortSignal | null | undefined,
    exec: () => Promise<T>,
  ): Promise<T>;
  scheduleEventOpen(
    connectionId: string,
    open: () => ServerEventStream,
  ): ServerEventStream;
  dropServerQueue(connectionId: string, error: Error, options?: DropServerQueueOptions): void;
  dispose(error?: Error): void;
}

interface InFlightEntry {
  readonly connectionId: string;
  bucket: "front" | "back";
}

interface QueuedRequest {
  readonly connectionId: string;
  readonly signal: AbortSignal | null | undefined;
  readonly exec: () => Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  abortListener: (() => void) | null;
}

interface DeferredEventEntry {
  readonly connectionId: string;
  activate(): void;
  cancel(): void;
}

const CLOSED_STATE: SlotValue<"connecting" | "open" | "closed"> = {
  get: () => "closed",
  subscribe: () => () => undefined,
};

function createClosedStream(): ServerEventStream {
  return {
    on: () => () => undefined,
    state: CLOSED_STATE,
    close: () => undefined,
  };
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function isBackgroundMethod(method: string | undefined): boolean {
  const normalized = (method ?? "GET").trim().toUpperCase();
  return normalized === "GET" || normalized === "HEAD";
}

/**
 * 보이는 서버 우선 요청 문(`shared/handoff/request-order.md`).
 *
 * - 앞 부류: 앞에 둔 서버(함대의 대표와 연 대화의 머신)로 가는 모든 요청 + 어느 서버든 GET·HEAD가 아닌 요청(쓰기/동작).
 *   줄 세우지 않고 동기 즉시 `exec()`를 호출한다(서버 1대에서는 지연·순서 변화 0).
 * - 뒤 부류: 보이지 않는 서버로 가는 GET·HEAD.
 *   첫 화면 구간(조용함 150ms 또는 상한 4,000ms) 동안 0건 시작,
 *   구간 종료 뒤에는 뒤 동시 2 이하 · 전체(앞+뒤) 5 미만에서 서버별 FIFO · 서버 간 라운드 로빈으로 실행.
 * - 보이지 않는 서버의 `events()`도 첫 화면 구간 종료 뒤 같은 순서로 연다.
 */
export function createRequestGate(options: RequestGateOptions = {}): RequestGate {
  const totalBudget = options.totalBudget ?? REQUEST_GATE_TOTAL_BUDGET;
  const backgroundLimit = options.backgroundLimit ?? REQUEST_GATE_BACKGROUND_LIMIT;
  const firstPaintQuietMs = options.firstPaintQuietMs ?? REQUEST_GATE_FIRST_PAINT_QUIET_MS;
  const firstPaintMaxMs = options.firstPaintMaxMs ?? REQUEST_GATE_FIRST_PAINT_MAX_MS;

  let leadId: string | null = null;
  let front: ReadonlySet<string> = new Set();
  let firstPaintActive = false;
  let disposed = false;

  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  let maxTimer: ReturnType<typeof setTimeout> | null = null;

  const inFlight = new Set<InFlightEntry>();
  let inFlightFront = 0;
  let inFlightBack = 0;

  const backRequestQueues = new Map<string, QueuedRequest[]>();
  const requestRrOrder: string[] = [];

  const deferredEventQueues = new Map<string, DeferredEventEntry[]>();
  const eventRrOrder: string[] = [];

  const clearQuietTimer = (): void => {
    if (quietTimer !== null) {
      clearTimeout(quietTimer);
      quietTimer = null;
    }
  };

  const clearMaxTimer = (): void => {
    if (maxTimer !== null) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
  };

  const clearFirstPaintTimers = (): void => {
    clearQuietTimer();
    clearMaxTimer();
  };

  const leadInFlightCount = (): number => {
    if (leadId === null) return 0;
    let count = 0;
    for (const entry of inFlight) {
      if (entry.connectionId === leadId) count += 1;
    }
    return count;
  };

  const detachAbortListener = (item: QueuedRequest): void => {
    if (item.signal && item.abortListener) {
      item.signal.removeEventListener("abort", item.abortListener);
      item.abortListener = null;
    }
  };

  const removeServerFromOrder = (order: string[], connectionId: string): void => {
    const idx = order.indexOf(connectionId);
    if (idx >= 0) order.splice(idx, 1);
  };

  const runNow = <T>(connectionId: string, bucket: "front" | "back", exec: () => Promise<T>): Promise<T> => {
    const entry: InFlightEntry = { connectionId, bucket };
    inFlight.add(entry);
    if (bucket === "front") inFlightFront += 1;
    else inFlightBack += 1;

    if (connectionId === leadId) {
      clearQuietTimer();
    }

    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (!inFlight.delete(entry)) return;
      if (entry.bucket === "front") inFlightFront -= 1;
      else inFlightBack -= 1;
      if (disposed) return;
      if (firstPaintActive) {
        maybeStartQuietTimer();
      } else {
        drainBackQueue();
      }
    };

    let promise: Promise<T>;
    try {
      promise = exec();
    } catch (error) {
      finish();
      return Promise.reject(error);
    }
    promise.then(finish, finish);
    return promise;
  };

  const flushAllDeferredEventsRoundRobin = (): void => {
    while (!disposed && !firstPaintActive && eventRrOrder.length > 0) {
      const serverId = eventRrOrder.shift()!;
      const queue = deferredEventQueues.get(serverId);
      if (!queue || queue.length === 0) {
        deferredEventQueues.delete(serverId);
        continue;
      }
      const next = queue.shift()!;
      if (queue.length > 0) eventRrOrder.push(serverId);
      else deferredEventQueues.delete(serverId);
      next.activate();
    }
  };

  const flushDeferredEventsForServer = (connectionId: string): void => {
    const queue = deferredEventQueues.get(connectionId);
    if (!queue) return;
    deferredEventQueues.delete(connectionId);
    removeServerFromOrder(eventRrOrder, connectionId);
    for (const entry of queue) {
      entry.activate();
    }
  };

  const drainBackQueue = (): void => {
    while (
      !disposed
      && !firstPaintActive
      && inFlightBack < backgroundLimit
      && (inFlightFront + inFlightBack) < totalBudget
      && requestRrOrder.length > 0
    ) {
      const serverId = requestRrOrder.shift()!;
      const queue = backRequestQueues.get(serverId);
      if (!queue || queue.length === 0) {
        backRequestQueues.delete(serverId);
        continue;
      }
      const item = queue.shift()!;
      if (queue.length > 0) requestRrOrder.push(serverId);
      else backRequestQueues.delete(serverId);

      detachAbortListener(item);
      if (item.signal?.aborted) {
        item.reject(createAbortError(item.signal.reason));
        continue;
      }
      runNow(item.connectionId, "back", item.exec).then(item.resolve, item.reject);
    }
  };

  const endFirstPaintWindow = (): void => {
    if (!firstPaintActive || disposed) return;
    firstPaintActive = false;
    clearFirstPaintTimers();
    flushAllDeferredEventsRoundRobin();
    drainBackQueue();
  };

  const maybeStartQuietTimer = (): void => {
    if (!firstPaintActive || disposed || quietTimer !== null) return;
    if (leadInFlightCount() !== 0) return;
    quietTimer = setTimeout(endFirstPaintWindow, firstPaintQuietMs);
  };

  const promoteQueuedRequestsForServer = (connectionId: string): void => {
    const queue = backRequestQueues.get(connectionId);
    if (!queue) return;
    backRequestQueues.delete(connectionId);
    removeServerFromOrder(requestRrOrder, connectionId);

    for (const item of queue) {
      detachAbortListener(item);
      if (item.signal?.aborted) {
        item.reject(createAbortError(item.signal.reason));
        continue;
      }
      runNow(item.connectionId, "front", item.exec).then(item.resolve, item.reject);
    }
  };

  /** 이미 줄 서 있거나 진행 중인 것까지 앞 부류로 올린다. */
  const bringForward = (connectionId: string): void => {
    for (const entry of inFlight) {
      if (entry.connectionId === connectionId && entry.bucket === "back") {
        entry.bucket = "front";
        inFlightBack -= 1;
        inFlightFront += 1;
      }
    }
    flushDeferredEventsForServer(connectionId);
    promoteQueuedRequestsForServer(connectionId);
  };

  const setFront = (connectionIds: readonly string[]): void => {
    if (disposed) return;
    const nextLead = connectionIds[0] ?? null;
    const added = connectionIds.filter((id) => !front.has(id));
    const leadChanged = nextLead !== leadId;
    front = new Set(connectionIds);
    leadId = nextLead;
    if (leadChanged) {
      clearFirstPaintTimers();
      firstPaintActive = nextLead !== null;
    }
    for (const id of added) bringForward(id);
    if (!leadChanged) return;
    if (nextLead === null) {
      flushAllDeferredEventsRoundRobin();
      drainBackQueue();
    } else if (firstPaintActive && !disposed) {
      maxTimer = setTimeout(endFirstPaintWindow, firstPaintMaxMs);
      maybeStartQuietTimer();
    }
  };

  const createDeferredEventStream = (connectionId: string, open: () => ServerEventStream): ServerEventStream => {
    type StreamState = "connecting" | "open" | "closed";
    let currentState: StreamState = "connecting";
    let closed = false;
    let underlying: ServerEventStream | null = null;
    let unsubUnderlyingState: (() => void) | null = null;
    const stateListeners = new Set<() => void>();
    const eventListeners = new Set<{
      readonly event: string;
      readonly listener: (data: string) => void;
      unsub: (() => void) | null;
    }>();

    const setState = (next: StreamState): void => {
      if (currentState === next) return;
      currentState = next;
      for (const listener of [...stateListeners]) listener();
    };

    const removeEntryFromQueue = (): void => {
      const queue = deferredEventQueues.get(connectionId);
      if (!queue) return;
      const idx = queue.indexOf(entry);
      if (idx >= 0) queue.splice(idx, 1);
      if (queue.length === 0) {
        deferredEventQueues.delete(connectionId);
        removeServerFromOrder(eventRrOrder, connectionId);
      }
    };

    const entry: DeferredEventEntry = {
      connectionId,
      activate(): void {
        if (closed || underlying !== null) return;
        const real = open();
        underlying = real;
        for (const sub of [...eventListeners]) {
          sub.unsub = real.on(sub.event, sub.listener);
        }
        setState(real.state.get());
        unsubUnderlyingState = real.state.subscribe(() => {
          if (closed) return;
          setState(real.state.get());
        });
      },
      cancel(): void {
        if (closed) return;
        closed = true;
        eventListeners.clear();
        setState("closed");
        stateListeners.clear();
      },
    };

    let queue = deferredEventQueues.get(connectionId);
    if (!queue) {
      queue = [];
      deferredEventQueues.set(connectionId, queue);
      eventRrOrder.push(connectionId);
    }
    queue.push(entry);

    return {
      on(event: string, listener: (data: string) => void): () => void {
        if (closed) return () => undefined;
        if (underlying !== null) return underlying.on(event, listener);
        const sub = { event, listener, unsub: null as (() => void) | null };
        eventListeners.add(sub);
        return () => {
          if (!eventListeners.delete(sub)) return;
          if (sub.unsub) {
            const unsub = sub.unsub;
            sub.unsub = null;
            unsub();
          }
        };
      },
      sendPresence(frame): boolean {
        if (closed || underlying === null) return false;
        return underlying.sendPresence?.(frame) ?? false;
      },
      offerConsoleWindow(report): boolean {
        if (closed || underlying === null) return false;
        return underlying.offerConsoleWindow?.(report) ?? false;
      },
      state: {
        get: () => currentState,
        subscribe(listener: () => void): () => void {
          if (closed) return () => undefined;
          stateListeners.add(listener);
          return () => { stateListeners.delete(listener); };
        },
      },
      close(): void {
        if (closed) return;
        closed = true;
        removeEntryFromQueue();
        if (unsubUnderlyingState) {
          const unsub = unsubUnderlyingState;
          unsubUnderlyingState = null;
          unsub();
        }
        for (const sub of eventListeners) {
          if (sub.unsub) {
            sub.unsub();
            sub.unsub = null;
          }
        }
        eventListeners.clear();
        if (underlying !== null) {
          const real = underlying;
          underlying = null;
          real.close();
        }
        setState("closed");
        stateListeners.clear();
      },
    };
  };

  return {
    setFront,
    isFirstPaintActive: () => firstPaintActive,

    scheduleRequest<T>(
      connectionId: string,
      method: string | undefined,
      signal: AbortSignal | null | undefined,
      exec: () => Promise<T>,
    ): Promise<T> {
      if (disposed) {
        return Promise.reject(createAbortError());
      }
      // 앞 부류: 보이는 서버의 모든 요청 또는 어느 서버든 GET/HEAD가 아닌 요청 → 동기 즉시 실행.
      if (front.has(connectionId) || !isBackgroundMethod(method)) {
        return runNow(connectionId, "front", exec);
      }

      // 뒤 부류: 보이지 않는 서버의 GET·HEAD.
      if (signal?.aborted) {
        return Promise.reject(createAbortError(signal.reason));
      }

      return new Promise<T>((resolve, reject) => {
        const item: QueuedRequest = {
          connectionId,
          signal,
          exec,
          resolve: resolve as (value: unknown) => void,
          reject,
          abortListener: null,
        };

        let queue = backRequestQueues.get(connectionId);
        if (!queue) {
          queue = [];
          backRequestQueues.set(connectionId, queue);
          requestRrOrder.push(connectionId);
        }
        queue.push(item);

        if (signal) {
          const onAbort = (): void => {
            detachAbortListener(item);
            const currentQueue = backRequestQueues.get(connectionId);
            if (currentQueue) {
              const idx = currentQueue.indexOf(item);
              if (idx >= 0) currentQueue.splice(idx, 1);
              if (currentQueue.length === 0) {
                backRequestQueues.delete(connectionId);
                removeServerFromOrder(requestRrOrder, connectionId);
              }
            }
            reject(createAbortError(signal.reason));
          };
          item.abortListener = onAbort;
          signal.addEventListener("abort", onAbort, { once: true });
        }

        if (!firstPaintActive) {
          drainBackQueue();
        }
      });
    },

    scheduleEventOpen(connectionId: string, open: () => ServerEventStream): ServerEventStream {
      if (disposed) return createClosedStream();
      if (!firstPaintActive || front.has(connectionId)) {
        return open();
      }
      return createDeferredEventStream(connectionId, open);
    },

    dropServerQueue(connectionId: string, error: Error, dropOptions?: DropServerQueueOptions): void {
      const queue = backRequestQueues.get(connectionId);
      if (queue) {
        backRequestQueues.delete(connectionId);
        removeServerFromOrder(requestRrOrder, connectionId);
        for (const item of queue) {
          detachAbortListener(item);
          item.reject(error);
        }
      }
      if (dropOptions?.closeDeferredEvents === true) {
        const events = deferredEventQueues.get(connectionId);
        if (events) {
          deferredEventQueues.delete(connectionId);
          removeServerFromOrder(eventRrOrder, connectionId);
          for (const entry of events) entry.cancel();
        }
      }
    },

    dispose(error?: Error): void {
      if (disposed) return;
      disposed = true;
      firstPaintActive = false;
      leadId = null;
      front = new Set();
      clearFirstPaintTimers();

      const rejectError = error ?? createAbortError();
      for (const queue of backRequestQueues.values()) {
        for (const item of queue) {
          detachAbortListener(item);
          item.reject(rejectError);
        }
      }
      backRequestQueues.clear();
      requestRrOrder.length = 0;

      for (const queue of deferredEventQueues.values()) {
        for (const entry of queue) entry.cancel();
      }
      deferredEventQueues.clear();
      eventRrOrder.length = 0;
    },
  };
}
