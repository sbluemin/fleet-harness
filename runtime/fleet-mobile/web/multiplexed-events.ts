import type { TransportEventStream } from "@fleet-console/screen/connection";

export interface EventSourceLike {
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  removeEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

export interface MultiplexedEventClientOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly createEventSource?: (url: string) => EventSourceLike;
  readonly eventsEndpoint?: string;
}

export interface MultiplexedEventClient {
  openChannel(serverId: string, path: string): TransportEventStream;
  /** Number of currently active (non-closed, non-failed) logical channels. */
  activeChannelCount(): number;
  /** True while the shared downstream EventSource is currently open/connecting. */
  hasActiveStream(): boolean;
  dispose(): void;
}

interface InternalChannel {
  channelId: string | null;
  streamId: string | null;
  opened: boolean;
  openDelivered: boolean;
  failed: boolean;
  errorDelivered: boolean;
  closed: boolean;
  onopenHandler: (() => void) | null;
  onerrorHandler: (() => void) | null;
  readonly listeners: Map<string, Set<(data: string) => void>>;
  deliverOpen(): void;
  deliverEvent(eventName: string, data: string): void;
  failOnce(): void;
}

type EarlyFrame =
  | { readonly kind: "o" }
  | { readonly kind: "e"; readonly eventName: string; readonly data: string }
  | { readonly kind: "x" };

interface ActiveStreamState {
  readonly es: EventSourceLike;
  streamId: string | null;
  readonly readyPromise: Promise<string>;
  readonly channelsById: Map<string, InternalChannel>;
  readonly pendingChannels: Set<InternalChannel>;
  readonly earlyFrames: Map<string, EarlyFrame[]>;
  pendingPostCount: number;
  broken: boolean;
}

const DEFAULT_EVENTS_ENDPOINT = "/app/v1/events";

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Single-`EventSource` multiplexed SSE client over `GET /app/v1/events`
 * (mobile-internal-spec v1.1 §3, §5.1).
 *
 * - Opens one downstream `EventSource` lazily on the first `openChannel()` call.
 * - Demuxes `o`, `e`, and `x` frames into independent `TransportEventStream` channels.
 * - NEVER auto-reconnects: if the shared `EventSource` drops, closes it immediately so the
 *   browser will not reconnect with a stale stream id, reports `onerror` once to every live
 *   channel, and opens a fresh stream on the next `openChannel()` call.
 */
export function createMultiplexedEventClient(
  options: MultiplexedEventClientOptions = {},
): MultiplexedEventClient {
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const createEventSourceFn =
    options.createEventSource ?? ((url: string) => new EventSource(url) as unknown as EventSourceLike);
  const endpoint = options.eventsEndpoint ?? DEFAULT_EVENTS_ENDPOINT;

  let currentStream: ActiveStreamState | null = null;
  let disposed = false;

  const sendChannelDelete = (streamId: string, channelId: string): void => {
    const url = `${endpoint}/${encodeURIComponent(streamId)}/channels/${encodeURIComponent(channelId)}`;
    try {
      void Promise.resolve(fetchFn(url, { method: "DELETE" })).catch(() => undefined);
    } catch {
      // Best-effort cleanup.
    }
  };

  const teardownStream = (state: ActiveStreamState, notifyFailure: boolean): void => {
    if (state.broken) return;
    state.broken = true;
    if (currentStream === state) {
      currentStream = null;
    }
    state.es.onerror = null;
    try {
      state.es.close();
    } catch {
      // Ignore close errors.
    }

    const toNotify = new Set<InternalChannel>([
      ...state.pendingChannels,
      ...state.channelsById.values(),
    ]);
    state.pendingChannels.clear();
    state.channelsById.clear();
    state.earlyFrames.clear();

    if (notifyFailure) {
      for (const ch of toNotify) {
        ch.failOnce();
      }
    }
  };

  const bufferEarlyFrame = (state: ActiveStreamState, channelId: string, frame: EarlyFrame): void => {
    if (state.pendingPostCount <= 0) return;
    let queue = state.earlyFrames.get(channelId);
    if (!queue) {
      queue = [];
      state.earlyFrames.set(channelId, queue);
    }
    queue.push(frame);
  };

  const ensureStream = (): ActiveStreamState => {
    if (currentStream && !currentStream.broken) {
      return currentStream;
    }

    let resolveReady!: (streamId: string) => void;
    let rejectReady!: (err: Error) => void;
    const readyPromise = new Promise<string>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // Prevent unhandled rejection if every channel was closed before stream broke.
    void readyPromise.catch(() => undefined);

    const es = createEventSourceFn(endpoint);
    const state: ActiveStreamState = {
      es,
      streamId: null,
      readyPromise,
      channelsById: new Map(),
      pendingChannels: new Set(),
      earlyFrames: new Map(),
      pendingPostCount: 0,
      broken: false,
    };
    currentStream = state;

    const failStream = (reason: string): void => {
      if (state.broken) return;
      const wasPendingHello = state.streamId === null;
      teardownStream(state, true);
      if (wasPendingHello) {
        rejectReady(new Error(reason));
      }
    };

    es.addEventListener("hello", (event) => {
      if (state.broken) return;
      const payload = parseJsonObject(event.data);
      const id = typeof payload?.stream === "string" && payload.stream.length > 0 ? payload.stream : null;
      if (!id) {
        failStream("invalid_hello_frame");
        return;
      }
      if (state.streamId === null) {
        state.streamId = id;
        resolveReady(id);
      }
    });

    es.addEventListener("o", (event) => {
      if (state.broken) return;
      const payload = parseJsonObject(event.data);
      const channelId = typeof payload?.c === "string" ? payload.c : null;
      if (!channelId) return;
      const ch = state.channelsById.get(channelId);
      if (ch) {
        ch.deliverOpen();
      } else {
        bufferEarlyFrame(state, channelId, { kind: "o" });
      }
    });

    es.addEventListener("e", (event) => {
      if (state.broken) return;
      const payload = parseJsonObject(event.data);
      const channelId = typeof payload?.c === "string" ? payload.c : null;
      const data = typeof payload?.d === "string" ? payload.d : null;
      if (!channelId || data === null) return;
      const eventName = typeof payload?.e === "string" && payload.e.length > 0 ? payload.e : "message";
      const ch = state.channelsById.get(channelId);
      if (ch) {
        ch.deliverEvent(eventName, data);
      } else {
        bufferEarlyFrame(state, channelId, { kind: "e", eventName, data });
      }
    });

    es.addEventListener("x", (event) => {
      if (state.broken) return;
      const payload = parseJsonObject(event.data);
      const channelId = typeof payload?.c === "string" ? payload.c : null;
      if (!channelId) return;
      const ch = state.channelsById.get(channelId);
      if (ch) {
        state.channelsById.delete(channelId);
        ch.failOnce();
      } else {
        bufferEarlyFrame(state, channelId, { kind: "x" });
      }
    });

    es.onerror = () => {
      // Spec §5.1: immediately close the broken EventSource (never rely on browser auto-reconnect).
      failStream("multiplex_stream_error");
    };

    return state;
  };

  const openChannel = (serverId: string, path: string): TransportEventStream => {
    const channel: InternalChannel = {
      channelId: null,
      streamId: null,
      opened: false,
      openDelivered: false,
      failed: false,
      errorDelivered: false,
      closed: false,
      onopenHandler: null,
      onerrorHandler: null,
      listeners: new Map(),

      deliverOpen() {
        if (channel.closed || channel.failed || channel.opened) return;
        channel.opened = true;
        if (channel.onopenHandler && !channel.openDelivered) {
          channel.openDelivered = true;
          channel.onopenHandler();
        }
      },

      deliverEvent(eventName: string, data: string) {
        if (channel.closed || channel.failed) return;
        const set = channel.listeners.get(eventName);
        if (!set || set.size === 0) return;
        for (const listener of [...set]) {
          if (channel.closed || channel.failed) break;
          listener(data);
        }
      },

      failOnce() {
        if (channel.closed || channel.failed) return;
        channel.failed = true;
        channel.listeners.clear();
        if (channel.onerrorHandler && !channel.errorDelivered) {
          channel.errorDelivered = true;
          channel.onerrorHandler();
        }
      },
    };

    let boundStream: ActiveStreamState | null = null;

    const handle: TransportEventStream = {
      get onopen() {
        return channel.onopenHandler;
      },
      set onopen(fn) {
        channel.onopenHandler = fn;
        if (fn && channel.opened && !channel.openDelivered && !channel.closed && !channel.failed) {
          channel.openDelivered = true;
          fn();
        }
      },

      get onerror() {
        return channel.onerrorHandler;
      },
      set onerror(fn) {
        channel.onerrorHandler = fn;
        if (fn && channel.failed && !channel.errorDelivered && !channel.closed) {
          channel.errorDelivered = true;
          fn();
        }
      },

      on(event: string, listener: (data: string) => void): () => void {
        if (channel.closed || channel.failed) {
          return () => undefined;
        }
        let set = channel.listeners.get(event);
        if (!set) {
          set = new Set();
          channel.listeners.set(event, set);
        }
        set.add(listener);
        return () => {
          set?.delete(listener);
        };
      },

      close(): void {
        if (channel.closed) return;
        channel.closed = true;
        channel.onopenHandler = null;
        channel.onerrorHandler = null;
        channel.listeners.clear();
        if (boundStream) {
          boundStream.pendingChannels.delete(channel);
          if (channel.channelId !== null) {
            boundStream.channelsById.delete(channel.channelId);
          }
        }
        if (channel.streamId !== null && channel.channelId !== null) {
          const sid = channel.streamId;
          const cid = channel.channelId;
          channel.channelId = null;
          sendChannelDelete(sid, cid);
        }
      },
    };

    if (disposed || !serverId || !path.startsWith("/api/v1/")) {
      channel.failOnce();
      return handle;
    }

    let state: ActiveStreamState;
    try {
      state = ensureStream();
    } catch {
      channel.failOnce();
      return handle;
    }
    boundStream = state;
    state.pendingChannels.add(channel);

    void (async () => {
      let streamId: string;
      try {
        streamId = await state.readyPromise;
      } catch {
        state.pendingChannels.delete(channel);
        channel.failOnce();
        return;
      }

      if (disposed || state.broken || channel.closed || channel.failed) {
        state.pendingChannels.delete(channel);
        if (!channel.closed && (disposed || state.broken)) {
          channel.failOnce();
        }
        return;
      }

      state.pendingPostCount += 1;
      try {
        const res = await fetchFn(`${endpoint}/${encodeURIComponent(streamId)}/channels`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ server: serverId, path }),
        });

        if (res.status !== 200) {
          state.pendingChannels.delete(channel);
          channel.failOnce();
          return;
        }

        const raw: unknown = await res.json().catch(() => null);
        const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
        const channelId = typeof obj?.channel === "string" && obj.channel.length > 0 ? obj.channel : null;
        if (!channelId) {
          state.pendingChannels.delete(channel);
          channel.failOnce();
          return;
        }

        const early = state.earlyFrames.get(channelId);
        state.earlyFrames.delete(channelId);

        if (disposed || state.broken || channel.closed || channel.failed) {
          state.pendingChannels.delete(channel);
          // Clean up server-side channel if document closed before POST returned.
          if (!state.broken) {
            sendChannelDelete(streamId, channelId);
          }
          if (!channel.closed) {
            channel.failOnce();
          }
          return;
        }

        state.pendingChannels.delete(channel);
        channel.streamId = streamId;
        channel.channelId = channelId;
        state.channelsById.set(channelId, channel);

        if (early) {
          for (const frame of early) {
            if (channel.closed || channel.failed) break;
            if (frame.kind === "o") {
              channel.deliverOpen();
            } else if (frame.kind === "e") {
              channel.deliverEvent(frame.eventName, frame.data);
            } else {
              state.channelsById.delete(channelId);
              channel.failOnce();
            }
          }
        }
      } catch {
        state.pendingChannels.delete(channel);
        channel.failOnce();
      } finally {
        state.pendingPostCount = Math.max(0, state.pendingPostCount - 1);
        if (state.pendingPostCount === 0) {
          state.earlyFrames.clear();
        }
      }
    })();

    return handle;
  };

  return {
    openChannel,
    activeChannelCount(): number {
      if (!currentStream || currentStream.broken) return 0;
      return currentStream.channelsById.size + currentStream.pendingChannels.size;
    },
    hasActiveStream(): boolean {
      return currentStream !== null && !currentStream.broken;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (currentStream) {
        teardownStream(currentStream, false);
      }
    },
  };
}
