import type { ManagedConnection } from "@fleet-console/screen/connection";

/** Minimum time hidden before `visibilitychange` wakes an already-`open` connection. */
export const DEFAULT_MIN_HIDDEN_MS_FOR_OPEN_RESUME = 15_000;
/** Coalesce window for simultaneous `online` and `visibilitychange` wake bursts (mirrors `WAKE_MIN_GAP_MS`). */
export const DEFAULT_WAKE_BURST_COALESCE_MS = 1_000;
/** Minimum interval between wakes while `reconnecting` (keeps attempts below the 10/min remote join budget). */
export const DEFAULT_WAKE_RECONNECT_COOLDOWN_MS = 8_000;
/** Minimum interval between wakes while `open` or `incompatible`. */
export const DEFAULT_WAKE_OPEN_COOLDOWN_MS = 5_000;

export interface WebWakeWindow {
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface WebWakeDocument {
  readonly visibilityState?: string;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export interface InstallWebConnectionWakeOptions {
  readonly window?: WebWakeWindow | null;
  readonly document?: WebWakeDocument | null;
  /** Clock function for deterministic tests (defaults to `Date.now`). */
  readonly now?: () => number;
  readonly minHiddenMsForOpenResume?: number;
  readonly burstCoalesceMs?: number;
  readonly reconnectCooldownMs?: number;
  readonly openCooldownMs?: number;
}

/**
 * Wires browser `online` and `visibilitychange` events to `ManagedConnection.wake(...)` with throttling:
 * - Brief tab switches while `open` do not tear down healthy streams (`minHiddenMsForOpenResume`).
 * - Simultaneous `online` + `visibilitychange` bursts coalesce within `burstCoalesceMs`.
 * - Repeated wakes while `reconnecting` are rate-limited (`reconnectCooldownMs`) to respect the remote join budget,
 *   while still letting a genuine `online` event fire after an earlier offline `resume`.
 * - Returns a `dispose` callback that removes every listener.
 */
export function installWebConnectionWake(
  connection: Pick<ManagedConnection, "status" | "wake">,
  options: InstallWebConnectionWakeOptions = {},
): () => void {
  const win = options.window !== undefined
    ? options.window
    : (typeof window !== "undefined" ? (window as unknown as WebWakeWindow) : null);
  const doc = options.document !== undefined
    ? options.document
    : (typeof document !== "undefined" ? (document as unknown as WebWakeDocument) : null);
  const now = options.now ?? (() => Date.now());
  const minHiddenMsForOpenResume = Math.max(
    0,
    options.minHiddenMsForOpenResume ?? DEFAULT_MIN_HIDDEN_MS_FOR_OPEN_RESUME,
  );
  const burstCoalesceMs = Math.max(0, options.burstCoalesceMs ?? DEFAULT_WAKE_BURST_COALESCE_MS);
  const reconnectCooldownMs = Math.max(0, options.reconnectCooldownMs ?? DEFAULT_WAKE_RECONNECT_COOLDOWN_MS);
  const openCooldownMs = Math.max(0, options.openCooldownMs ?? DEFAULT_WAKE_OPEN_COOLDOWN_MS);

  let disposed = false;
  let hiddenAt: number | null = doc?.visibilityState === "hidden" ? now() : null;
  let lastWakeAt = Number.NEGATIVE_INFINITY;
  let lastOpenWakeAt = Number.NEGATIVE_INFINITY;
  let lastReconnectResumeAt = Number.NEGATIVE_INFINITY;
  let lastReconnectOnlineAt = Number.NEGATIVE_INFINITY;

  const unsubscribeStatus = connection.status.subscribe(() => {
    if (disposed) return;
    if (connection.status.get() === "open") {
      lastReconnectResumeAt = Number.NEGATIVE_INFINITY;
      lastReconnectOnlineAt = Number.NEGATIVE_INFINITY;
    }
  });

  function tryWake(reason: "online" | "resume", awayMs: number | null): void {
    if (disposed) return;
    const status = connection.status.get();
    if (status === "closed" || status === "unauthorized" || status === "connecting") {
      return;
    }

    const t = now();
    if (reason === "resume" && status === "open") {
      if (awayMs === null || awayMs < minHiddenMsForOpenResume) {
        return;
      }
    }

    if (t - lastWakeAt < burstCoalesceMs) {
      return;
    }

    if (status === "reconnecting") {
      if (reason === "online") {
        if (t - lastReconnectOnlineAt < reconnectCooldownMs) return;
        lastReconnectOnlineAt = t;
      } else {
        if (t - lastReconnectResumeAt < reconnectCooldownMs) return;
        lastReconnectResumeAt = t;
      }
    } else {
      if (t - lastOpenWakeAt < openCooldownMs) return;
      lastOpenWakeAt = t;
    }

    lastWakeAt = t;
    connection.wake(reason);
  }

  const onOnline = (): void => {
    tryWake("online", null);
  };

  const onVisibilityChange = (): void => {
    if (disposed) return;
    const state = doc?.visibilityState;
    if (state === "hidden") {
      if (hiddenAt === null) hiddenAt = now();
      return;
    }
    if (state !== "visible") return;
    const awayMs = hiddenAt === null ? null : Math.max(0, now() - hiddenAt);
    hiddenAt = null;
    tryWake("resume", awayMs);
  };

  win?.addEventListener?.("online", onOnline);
  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  return () => {
    if (disposed) return;
    disposed = true;
    win?.removeEventListener?.("online", onOnline);
    doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
    unsubscribeStatus();
  };
}
