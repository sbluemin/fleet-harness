import {
  encodeConsoleEventFrame,
  parseConsoleEventFrame,
} from "@fleet-console/protocol/foundation/events/contract";
import { PRESENCE_EVENTS } from "@fleet-console/protocol/foundation/presence/contract";

import type {
  ChromePresenceEventPayload,
  ChromePresenceSendInput,
  ChromeSurfaceRef,
} from "../bridge/chrome.js";
import type {
  ConnectionSocketRelay,
  SocketClosedPush,
  SocketMessagePush,
} from "./connection-socket-relay.js";

const FORWARDED_PRESENCE_EVENTS = new Set<string>([
  PRESENCE_EVENTS.devices,
  PRESENCE_EVENTS.activity,
  PRESENCE_EVENTS.audience,
  PRESENCE_EVENTS.cursor,
  PRESENCE_EVENTS.click,
]);

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 5_000;

interface DetachedPresenceSession {
  readonly windowId: string;
  readonly surface: ChromeSurfaceRef;
  readonly ownerToken: object;
  socketId: string | null;
  generation: number;
  active: boolean;
  reconnectDelayMs: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}

export interface DetachedPresenceRelayDeps {
  readonly socketRelay: ConnectionSocketRelay;
  readonly emitPresenceEvent: (
    windowId: string,
    payload: ChromePresenceEventPayload,
  ) => void;
}

export interface DetachedPresenceRelay {
  setPresenceActive(input: {
    readonly windowId: string;
    readonly surface: ChromeSurfaceRef;
    readonly active: boolean;
  }): Promise<{ readonly ok: true }>;
  sendPresence(input: {
    readonly windowId: string;
    readonly payload: ChromePresenceSendInput;
  }): { readonly ok: boolean };
  handleSocketMessage(ownerSender: unknown, event: SocketMessagePush): boolean;
  handleSocketClosed(ownerSender: unknown, event: SocketClosedPush): boolean;
  closeWindow(windowId: string): void;
  closeConnection(connectionId: string): void;
  dispose(): void;
}

/**
 * Main-process presence-only events relay for detached Fleet Browser windows (`browser-window.html`).
 *
 * Reuses `ConnectionSocketRelay`'s `kind: "events"` WebSocket (preserving TLS pinning, remote cookies,
 * `X-Fleet-Presence: 1/desktop` device grouping, and credit flow control) without exposing generic
 * `connections.*` socket IPC to detached browser windows.
 */
export function createDetachedPresenceRelay(deps: DetachedPresenceRelayDeps): DetachedPresenceRelay {
  const byWindowId = new Map<string, DetachedPresenceSession>();
  const byToken = new Map<object, DetachedPresenceSession>();
  let disposed = false;

  const clearReconnect = (session: DetachedPresenceSession): void => {
    if (session.reconnectTimer !== null) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
  };

  const closeSessionSocket = (session: DetachedPresenceSession): void => {
    clearReconnect(session);
    const socketId = session.socketId;
    session.socketId = null;
    if (socketId !== null) {
      deps.socketRelay.socketClose(socketId, 1000, "presence_closed", session.ownerToken);
    }
    deps.socketRelay.closeForSender(session.ownerToken);
  };

  const emitState = (
    session: DetachedPresenceSession,
    state: "connecting" | "open" | "closed",
  ): void => {
    deps.emitPresenceEvent(session.windowId, {
      surface: session.surface,
      kind: "state",
      state,
    });
  };

  const scheduleReconnect = (session: DetachedPresenceSession, generation: number): void => {
    if (disposed || !session.active || session.generation !== generation) return;
    clearReconnect(session);
    const delay = session.reconnectDelayMs;
    session.reconnectDelayMs = Math.min(RECONNECT_MAX_MS, delay * 2);
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      if (disposed || !session.active || session.generation !== generation) return;
      void openSessionSocket(session, generation);
    }, delay);
    session.reconnectTimer.unref?.();
  };

  const openSessionSocket = async (
    session: DetachedPresenceSession,
    generation: number,
  ): Promise<void> => {
    if (disposed || !session.active || session.generation !== generation) return;
    emitState(session, "connecting");
    const result = await deps.socketRelay.socketOpen(
      { id: session.surface.connectionId, kind: "events", fields: {} },
      session.ownerToken,
    );
    if (disposed || !session.active || session.generation !== generation) {
      if (result.ok) {
        deps.socketRelay.socketClose(result.socketId, 1000, "presence_stale", session.ownerToken);
      }
      return;
    }
    if (!result.ok) {
      emitState(session, "closed");
      scheduleReconnect(session, generation);
      return;
    }
    session.socketId = result.socketId;
    session.reconnectDelayMs = RECONNECT_BASE_MS;
    emitState(session, "open");
  };

  const dropSession = (session: DetachedPresenceSession): void => {
    session.active = false;
    session.generation += 1;
    closeSessionSocket(session);
    byWindowId.delete(session.windowId);
    byToken.delete(session.ownerToken);
  };

  return {
    async setPresenceActive({ windowId, surface, active }) {
      if (disposed) return { ok: true };
      const existing = byWindowId.get(windowId);
      if (!active) {
        if (existing) {
          dropSession(existing);
          emitState(existing, "closed");
        }
        return { ok: true };
      }

      if (
        existing
        && existing.surface.connectionId === surface.connectionId
        && existing.surface.surfaceId === surface.surfaceId
        && existing.active
      ) {
        if (existing.socketId !== null) {
          emitState(existing, "open");
          return { ok: true };
        }
        return { ok: true };
      }

      if (existing) dropSession(existing);

      const session: DetachedPresenceSession = {
        windowId,
        surface,
        ownerToken: {},
        socketId: null,
        generation: 1,
        active: true,
        reconnectDelayMs: RECONNECT_BASE_MS,
        reconnectTimer: null,
      };
      byWindowId.set(windowId, session);
      byToken.set(session.ownerToken, session);
      await openSessionSocket(session, session.generation);
      return { ok: true };
    },

    sendPresence({ windowId, payload }) {
      if (disposed) return { ok: false };
      const session = byWindowId.get(windowId);
      if (
        !session
        || !session.active
        || session.socketId === null
        || session.surface.connectionId !== payload.surface.connectionId
        || session.surface.surfaceId !== payload.surface.surfaceId
      ) {
        return { ok: false };
      }
      let encoded: string;
      try {
        encoded = encodeConsoleEventFrame(payload.event, payload.data);
      } catch {
        return { ok: false };
      }
      return deps.socketRelay.socketSend(session.socketId, encoded, session.ownerToken);
    },

    handleSocketMessage(ownerSender, event) {
      if (!ownerSender || typeof ownerSender !== "object") return false;
      const session = byToken.get(ownerSender);
      if (!session) return false;
      deps.socketRelay.socketAck(event.socketId, event.byteLength, session.ownerToken);
      if (disposed || !session.active || session.socketId !== event.socketId) return true;
      if (typeof event.data !== "string") return true;
      const parsed = parseConsoleEventFrame(event.data);
      if (!parsed || !FORWARDED_PRESENCE_EVENTS.has(parsed.event)) return true;
      deps.emitPresenceEvent(session.windowId, {
        surface: session.surface,
        kind: "event",
        event: parsed.event,
        data: parsed.data,
      });
      return true;
    },

    handleSocketClosed(ownerSender, event) {
      if (!ownerSender || typeof ownerSender !== "object") return false;
      const session = byToken.get(ownerSender);
      if (!session) return false;
      if (session.socketId === event.socketId) {
        session.socketId = null;
        emitState(session, "closed");
        if (!disposed && session.active) {
          scheduleReconnect(session, session.generation);
        }
      }
      return true;
    },

    closeWindow(windowId) {
      const session = byWindowId.get(windowId);
      if (session) dropSession(session);
    },

    closeConnection(connectionId) {
      for (const session of [...byWindowId.values()]) {
        if (session.surface.connectionId === connectionId) {
          dropSession(session);
          emitState(session, "closed");
        }
      }
    },

    dispose() {
      disposed = true;
      for (const session of [...byWindowId.values()]) {
        dropSession(session);
      }
    },
  };
}
