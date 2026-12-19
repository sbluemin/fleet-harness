/**
 * Deterministic, timer-free state helpers for Fleet presence v1:
 * - `PresenceDeviceListTracker`: rev-gated `presence:devices` state & legacy-server gating.
 * - `PresenceSeqTracker`: per-socket/per-device monotonic `seq` validation and stamping.
 * - `PresenceRateLimiter`: fixed-1s-window limits for activity (2/s), cursor (12/s), click (4/s).
 * - `PresenceCursorCoalescer`: latest-wins cursor buffer where `visible: false` replaces pending moves.
 *
 * Pure, runtime-agnostic — no Web APIs, no Node built-ins, no hidden timers.
 */

import {
  PRESENCE_RATE_LIMITS,
  parsePresenceDevicesFrame,
  parsePresenceDevicesPayload,
  type PresenceCursorClientPayload,
  type PresenceDevicesPayload,
  type PresenceParseResult,
} from "./contract.js";

export type PresenceRateKind = keyof typeof PRESENCE_RATE_LIMITS;

/**
 * Tracks the active `presence:devices` snapshot for one event socket.
 * Call `reset()` on disconnect/reconnect so stale `rev` and rows are discarded immediately.
 */
export interface PresenceDeviceListTracker {
  readonly current: PresenceDevicesPayload | null;
  readonly lastRev: number;
  /** True only after at least one valid `presence:devices` frame on the current socket. */
  readonly supported: boolean;
  applyData(rawData: unknown): PresenceParseResult<PresenceDevicesPayload>;
  applyFrame(rawFrame: unknown): PresenceParseResult<PresenceDevicesPayload>;
  reset(): void;
}

export function createPresenceDeviceListTracker(): PresenceDeviceListTracker {
  let current: PresenceDevicesPayload | null = null;
  let lastRev = 0;

  return {
    get current() {
      return current;
    },
    get lastRev() {
      return lastRev;
    },
    get supported() {
      return current !== null;
    },
    applyData(rawData: unknown) {
      const result = parsePresenceDevicesPayload(rawData, lastRev);
      if (result.status === "apply") {
        current = result.data;
        lastRev = result.data.rev;
      }
      return result;
    },
    applyFrame(rawFrame: unknown) {
      const result = parsePresenceDevicesFrame(rawFrame, lastRev);
      if (result.status === "apply") {
        current = result.data;
        lastRev = result.data.rev;
      }
      return result;
    },
    reset() {
      current = null;
      lastRev = 0;
    },
  };
}

/**
 * Monotonic sequence tracker used by:
 * - Server: validating inbound C->S `seq` per sending socket, and stamping outbound S->C `seq` per device.
 * - Client: dropping out-of-order or duplicate S->C activity/cursor/click frames per device.
 */
export interface PresenceSeqTracker {
  readonly lastAccepted: number;
  accept(seq: number): "apply" | "stale" | "invalid";
  next(): number;
  reset(): void;
}

export function createPresenceSeqTracker(initial = 0): PresenceSeqTracker {
  let last = Number.isSafeInteger(initial) && initial >= 0 ? initial : 0;

  return {
    get lastAccepted() {
      return last;
    },
    accept(seq: number) {
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) return "invalid";
      if (seq <= last) return "stale";
      last = seq;
      return "apply";
    },
    next() {
      last += 1;
      return last;
    },
    reset() {
      last = 0;
    },
  };
}

/**
 * Sliding 1-second-window rate limiter enforcing `PRESENCE_RATE_LIMITS` per device:
 * - `activity`: max 2 / 1000ms
 * - `cursor`: max 12 / 1000ms
 * - `click`: max 4 / 1000ms
 */
export interface PresenceRateLimiter {
  tryConsume(kind: PresenceRateKind, nowMs: number): boolean;
  reset(kind?: PresenceRateKind): void;
}

const WINDOW_MS = 1_000;

export function createPresenceRateLimiter(): PresenceRateLimiter {
  const buckets: Record<PresenceRateKind, number[]> = {
    activity: [],
    cursor: [],
    click: [],
  };

  function prune(list: number[], nowMs: number): void {
    const cutoff = nowMs - WINDOW_MS;
    while (list.length > 0 && (list[0] ?? 0) <= cutoff) {
      list.shift();
    }
  }

  return {
    tryConsume(kind: PresenceRateKind, nowMs: number) {
      if (!Number.isFinite(nowMs)) return false;
      const list = buckets[kind];
      prune(list, nowMs);
      const limit = PRESENCE_RATE_LIMITS[kind].maxPerSecond;
      if (list.length >= limit) return false;
      list.push(nowMs);
      return true;
    },
    reset(kind?: PresenceRateKind) {
      if (kind) {
        buckets[kind].length = 0;
        return;
      }
      buckets.activity.length = 0;
      buckets.cursor.length = 0;
      buckets.click.length = 0;
    },
  };
}

/**
 * Latest-wins cursor sample coalescer (used by the representative window on send,
 * and by the server when a subscriber is congested).
 *
 * Semantics:
 * - Only the newest pending cursor sample is kept.
 * - A `visible: false` hide/clear sample immediately replaces any pending visible move.
 * - Call `clear()` when the representative window switches or the target changes.
 */
export interface PresenceCursorCoalescer<T extends { readonly visible: boolean } = PresenceCursorClientPayload> {
  readonly hasPending: boolean;
  push(sample: T): void;
  flush(): T | null;
  clear(): void;
}

export function createPresenceCursorCoalescer<
  T extends { readonly visible: boolean } = PresenceCursorClientPayload,
>(): PresenceCursorCoalescer<T> {
  let pending: T | null = null;

  return {
    get hasPending() {
      return pending !== null;
    },
    push(sample: T) {
      pending = sample;
    },
    flush() {
      const value = pending;
      pending = null;
      return value;
    },
    clear() {
      pending = null;
    },
  };
}
