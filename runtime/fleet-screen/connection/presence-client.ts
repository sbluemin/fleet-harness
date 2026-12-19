/**
 * Connection-scoped Fleet presence v1 client (`@fleet-console/screen/connection`).
 *
 * Responsibilities:
 * - Maintains one subscription over a connection's shared `ServerEventStream` for the
 *   connection's lifetime (so opening/closing the emblem menu never misses the initial list).
 * - Gates all detailed presence emission on `supported === true` (after at least one valid
 *   `presence:devices` snapshot on the current socket) and `isSender() === true`.
 * - Shares one monotonic outbound `seq` counter and one per-device `PresenceRateLimiter`
 *   across activity, cursor, and click so the pointer component can attach without
 *   sequence collisions.
 * - Delays mobile (`ios`/`android`) `online -> away` display transitions by
 *   `PRESENCE_TIMINGS.mobileAwayDelayMs` to prevent flicker while applying removals immediately.
 * - Reverts `editing` activity to `viewing` after `PRESENCE_TIMINGS.editingIdleMs` (5s)
 *   without actual input.
 * - Delivers `presence:audience`, `presence:cursor`, and `presence:click` directly to
 *   dedicated subscribers without notifying device-list subscribers (zero list React renders
 *   on pointer movement).
 *
 * Pure and runtime-agnostic: no React, no DOM, no product imports.
 */

import {
  PRESENCE_EVENTS,
  PRESENCE_PROTOCOL_VERSION,
  PRESENCE_TIMINGS,
  canEmitPresencePointer,
  createCursorHiddenClientPayload,
  isMobilePresenceDeviceKind,
  parsePresenceActivityClientPayload,
  parsePresenceActivityServerPayload,
  parsePresenceAudiencePayload,
  parsePresenceClickClientPayload,
  parsePresenceClickServerPayload,
  parsePresenceCursorClientPayload,
  parsePresenceCursorServerPayload,
  type PresenceActivityMode,
  type PresenceActivityServerPayload,
  type PresenceAudiencePayload,
  type PresenceClickServerPayload,
  type PresenceCursorServerPayload,
  type PresenceDeviceKind,
  type PresenceDeviceState,
  type PresencePoint,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import {
  createPresenceDeviceListTracker,
  createPresenceRateLimiter,
  createPresenceSeqTracker,
  type PresenceSeqTracker,
} from "@fleet-console/protocol/foundation/presence/state";
import type { PresenceClientFrame, ServerEventStream } from "../slots/index.js";

export interface PresenceActivityInput {
  readonly surface: PresenceSurface;
  readonly target: string | null;
  readonly mode: PresenceActivityMode;
}

export interface PresenceActivityView {
  readonly surface: PresenceSurface;
  readonly target: string | null;
  readonly mode: PresenceActivityMode;
}

export interface PresenceDeviceView {
  readonly id: string;
  readonly name: string;
  readonly kind: PresenceDeviceKind;
  readonly state: PresenceDeviceState;
  readonly isSelf: boolean;
  readonly activity: PresenceActivityView | null;
}

export interface PresenceListSnapshot {
  readonly supported: boolean;
  readonly selfId: string | null;
  readonly devices: readonly PresenceDeviceView[];
}

export type PresenceCursorSendInput =
  | {
    readonly surface: PresenceSurface;
    readonly target: string;
    readonly anchor: string;
    readonly point: PresencePoint;
    readonly visible: true;
  }
  | {
    readonly surface: PresenceSurface;
    readonly target: string;
    readonly visible: false;
  };

export interface PresenceClickSendInput {
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly anchor: string;
  readonly point: PresencePoint;
}

export interface PresenceClientTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CreatePresenceClientOptions {
  readonly stream?: ServerEventStream;
  /** If true (default), `dispose()` also closes `stream`. */
  readonly ownsStream?: boolean;
  /** Initial representative-window sender ownership (default `true`). */
  readonly initialSender?: boolean;
  /** Optional clock override for deterministic tests. */
  readonly now?: () => number;
  /** Optional timer override for deterministic tests. */
  readonly timers?: PresenceClientTimers;
}

export interface PresenceClient {
  /** Borrow the boot-authorized event stream. Release on replacement or disconnect. */
  attach(stream: ServerEventStream): () => void;
  /** Snapshot for the device-list UI (`useSyncExternalStore`). */
  getSnapshot(): PresenceListSnapshot;
  /** Subscribe to device-list / activity snapshot changes (never fires for cursor/click/audience). */
  subscribe(listener: () => void): () => void;

  /** Whether the current socket has completed `presence:devices` negotiation. */
  isSupported(): boolean;
  /** Whether this window currently holds representative-window send ownership. */
  isSender(): boolean;
  /**
   * Claim or release representative-window send ownership.
   * Releasing (`false`) discards pending activity transitions and cancels the editing idle timer.
   */
  setSender(active: boolean): void;
  /** Stop deferred writes on window blur, retaining only a stable viewing activity. */
  suspendActivity(): void;
  /** Subscribe to sender-ownership changes. */
  subscribeSender(listener: (active: boolean) => void): () => void;

  /** Currently enabled `presence:audience` targets on this socket. */
  getAudienceTargets(): ReadonlySet<string>;
  /** Subscribe to `presence:audience` updates (for pointer emission gating). */
  subscribeAudience(listener: (event: PresenceAudiencePayload) => void): () => void;
  /** Subscribe to validated, seq-ordered inbound `presence:cursor` frames. */
  subscribeCursor(listener: (event: PresenceCursorServerPayload) => void): () => void;
  /** Subscribe to validated, seq-ordered inbound `presence:click` frames. */
  subscribeClick(listener: (event: PresenceClickServerPayload) => void): () => void;

  /** True when the socket is negotiated, this window is the sender, and `target` has an audience. */
  canSendPointer(target: string | null): boolean;

  /** Send a rate-limited (2/s) activity transition using the shared outbound `seq`. */
  setActivity(input: PresenceActivityInput): boolean;
  /**
   * Report actual user text input (never focus alone).
   * Transitions to `editing` and resets the 5s auto-revert timer to `viewing`.
   */
  notifyEditingInput(surface: PresenceSurface, target: string): boolean;

  /** Send a validated, rate-limited (12/s) cursor frame using the shared outbound `seq`. */
  sendCursor(input: PresenceCursorSendInput): boolean;
  /** Send a cursor-hidden frame (`visible: false`, no anchor/point) using the shared outbound `seq`. */
  sendCursorHidden(surface: PresenceSurface, target: string): boolean;
  /** Send a validated, rate-limited (4/s) click frame using the shared outbound `seq`. */
  sendClick(input: PresenceClickSendInput): boolean;

  /** Tear down subscriptions and timers. */
  dispose(): void;
}

const DEFAULT_TIMERS: PresenceClientTimers = {
  setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const EMPTY_SNAPSHOT: PresenceListSnapshot = Object.freeze({
  supported: false,
  selfId: null,
  devices: Object.freeze([]),
});

function parseJsonData(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function sameActivity(
  a: PresenceActivityInput | null,
  b: PresenceActivityInput | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.surface === b.surface && a.target === b.target && a.mode === b.mode;
}

const ACTIVITY_WINDOW_RETRY_MS = 510;

export function createPresenceClient(options: CreatePresenceClientOptions): PresenceClient {
  let stream: ServerEventStream | undefined;
  const ownsStream = options.ownsStream ?? true;
  const now = options.now ?? (() => Date.now());
  const timers = options.timers ?? DEFAULT_TIMERS;

  const deviceTracker = createPresenceDeviceListTracker();
  const outboundSeq = createPresenceSeqTracker(0);
  const rateLimiter = createPresenceRateLimiter();

  const inboundSeqByDevice = new Map<string, PresenceSeqTracker>();
  const activitiesByDevice = new Map<string, PresenceActivityView>();
  const displayedStateByDevice = new Map<string, PresenceDeviceState>();
  const mobileAwayTimers = new Map<string, unknown>();
  const audienceTargets = new Set<string>();

  const listListeners = new Set<() => void>();
  const senderListeners = new Set<(active: boolean) => void>();
  const audienceListeners = new Set<(event: PresenceAudiencePayload) => void>();
  const cursorListeners = new Set<(event: PresenceCursorServerPayload) => void>();
  const clickListeners = new Set<(event: PresenceClickServerPayload) => void>();

  let senderActive = options.initialSender ?? true;
  let disposed = false;
  let snapshot: PresenceListSnapshot = EMPTY_SNAPSHOT;

  let lastSentActivity: PresenceActivityInput | null = null;
  let pendingActivity: PresenceActivityInput | null = null;
  let activityFlushTimer: unknown = null;
  let editingTarget: { readonly surface: PresenceSurface; readonly target: string } | null = null;
  let editingIdleTimer: unknown = null;

  function clearTimer(handle: unknown): null {
    if (handle !== null) {
      timers.clearTimeout(handle);
    }
    return null;
  }

  function clearMobileAwayTimer(deviceId: string): void {
    const timer = mobileAwayTimers.get(deviceId);
    if (timer !== undefined) {
      timers.clearTimeout(timer);
      mobileAwayTimers.delete(deviceId);
    }
  }

  function clearAllMobileAwayTimers(): void {
    for (const timer of mobileAwayTimers.values()) {
      timers.clearTimeout(timer);
    }
    mobileAwayTimers.clear();
  }

  function rebuildSnapshot(): void {
    const current = deviceTracker.current;
    if (current === null) {
      snapshot = EMPTY_SNAPSHOT;
      return;
    }
    const devices: PresenceDeviceView[] = current.devices.map((row) => {
      const state = displayedStateByDevice.get(row.id) ?? row.state;
      const isMobile = isMobilePresenceDeviceKind(row.kind);
      const activity = row.state === "online" && !isMobile
        ? (activitiesByDevice.get(row.id) ?? null)
        : null;
      return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        state,
        isSelf: row.id === current.selfId,
        activity,
      };
    });
    snapshot = Object.freeze({
      supported: true,
      selfId: current.selfId,
      devices: Object.freeze(devices),
    });
  }

  function notifyListListeners(): void {
    for (const listener of [...listListeners]) {
      listener();
    }
  }

  function cancelPendingActivity(): void {
    activityFlushTimer = clearTimer(activityFlushTimer);
    editingIdleTimer = clearTimer(editingIdleTimer);
    editingTarget = null;
    pendingActivity = null;
    lastSentActivity = null;
  }

  function resetSocketState(notify: boolean): void {
    clearAllMobileAwayTimers();
    cancelPendingActivity();
    deviceTracker.reset();
    outboundSeq.reset();
    rateLimiter.reset();
    inboundSeqByDevice.clear();
    activitiesByDevice.clear();
    displayedStateByDevice.clear();
    audienceTargets.clear();

    const hadSnapshot = snapshot !== EMPTY_SNAPSHOT;
    snapshot = EMPTY_SNAPSHOT;
    if (notify && hadSnapshot) {
      notifyListListeners();
    }
  }

  function getOrCreateInboundSeq(deviceId: string): PresenceSeqTracker {
    let tracker = inboundSeqByDevice.get(deviceId);
    if (!tracker) {
      tracker = createPresenceSeqTracker(0);
      inboundSeqByDevice.set(deviceId, tracker);
    }
    return tracker;
  }

  function canEmitOnSocket(): boolean {
    return !disposed
      && stream?.state.get() === "open"
      && typeof stream.sendPresence === "function"
      && deviceTracker.supported
      && senderActive;
  }

  function sendFrame(frame: PresenceClientFrame): boolean {
    if (!canEmitOnSocket()) return false;
    try {
      return stream?.sendPresence?.(frame) ?? false;
    } catch {
      return false;
    }
  }

  type ActivitySendOutcome = "sent" | "rate-limited" | "invalid" | "unavailable";

  function sendActivityNow(input: PresenceActivityInput): ActivitySendOutcome {
    const check = parsePresenceActivityClientPayload({
      v: PRESENCE_PROTOCOL_VERSION,
      seq: 1,
      surface: input.surface,
      target: input.target,
      mode: input.mode,
    });
    if (check.status !== "apply") return "invalid";
    if (!canEmitOnSocket()) return "unavailable";
    if (!rateLimiter.tryConsume("activity", now())) return "rate-limited";
    const seq = outboundSeq.next();
    const sent = sendFrame({
      event: PRESENCE_EVENTS.activity,
      data: {
        v: PRESENCE_PROTOCOL_VERSION,
        seq,
        surface: check.data.surface,
        target: check.data.target,
        mode: check.data.mode,
      },
    });
    if (sent) {
      lastSentActivity = {
        surface: check.data.surface,
        target: check.data.target,
        mode: check.data.mode,
      };
      return "sent";
    }
    return "unavailable";
  }

  function scheduleActivityFlush(): void {
    if (activityFlushTimer !== null) return;
    activityFlushTimer = timers.setTimeout(() => {
      activityFlushTimer = null;
      if (disposed || pendingActivity === null) return;
      const next = pendingActivity;
      pendingActivity = null;
      if (sameActivity(next, lastSentActivity)) return;
      const outcome = sendActivityNow(next);
      if (outcome === "rate-limited" && canEmitOnSocket()) {
        pendingActivity = next;
        scheduleActivityFlush();
      }
    }, ACTIVITY_WINDOW_RETRY_MS);
  }

  function scheduleEditingIdleRevert(surface: PresenceSurface, target: string): void {
    editingTarget = { surface, target };
    editingIdleTimer = clearTimer(editingIdleTimer);
    editingIdleTimer = timers.setTimeout(() => {
      editingIdleTimer = null;
      const current = editingTarget;
      editingTarget = null;
      if (disposed || current === null || !canEmitOnSocket()) return;
      submitActivity({
        surface: current.surface,
        target: current.target,
        mode: "viewing",
      });
    }, PRESENCE_TIMINGS.editingIdleResetMs);
  }

  function submitActivity(input: PresenceActivityInput): boolean {
    if (input.mode === "editing" && input.target !== null) {
      scheduleEditingIdleRevert(input.surface, input.target);
    } else if (editingTarget !== null) {
      editingTarget = null;
      editingIdleTimer = clearTimer(editingIdleTimer);
    }

    if (!canEmitOnSocket()) return false;
    if (sameActivity(input, lastSentActivity) && pendingActivity === null) return true;

    const outcome = sendActivityNow(input);
    if (outcome === "sent") {
      pendingActivity = null;
      activityFlushTimer = clearTimer(activityFlushTimer);
      return true;
    }

    if (outcome === "rate-limited") {
      // Rate-limited: coalesce to the latest transition and flush when the 1s window allows.
      pendingActivity = input;
      scheduleActivityFlush();
      return false;
    }

    // Invalid input or unavailable socket: drop without scheduling a retry timer.
    pendingActivity = null;
    activityFlushTimer = clearTimer(activityFlushTimer);
    return false;
  }

  function handleDevices(rawData: string): void {
    if (disposed) return;
    const parsed = parseJsonData(rawData);
    const result = deviceTracker.applyData(parsed);
    if (result.status !== "apply") return;

    const nextIds = new Set<string>();
    for (const row of result.data.devices) {
      nextIds.add(row.id);
      const prevState = displayedStateByDevice.get(row.id);
      if (row.state === "online") {
        clearMobileAwayTimer(row.id);
        displayedStateByDevice.set(row.id, "online");
      } else {
        // Actual away always drops cached activity immediately.
        activitiesByDevice.delete(row.id);
        if (prevState === "online" && isMobilePresenceDeviceKind(row.kind)) {
          // Delay only the displayed transition for mobile devices so brief app switches do not flicker.
          if (!mobileAwayTimers.has(row.id)) {
            const deviceId = row.id;
            const timer = timers.setTimeout(() => {
              mobileAwayTimers.delete(deviceId);
              if (disposed) return;
              const stillCurrent = deviceTracker.current?.devices.find((d) => d.id === deviceId);
              if (!stillCurrent || stillCurrent.state !== "away") return;
              displayedStateByDevice.set(deviceId, "away");
              rebuildSnapshot();
              notifyListListeners();
            }, PRESENCE_TIMINGS.mobileAwayDebounceMs);
            mobileAwayTimers.set(deviceId, timer);
          }
        } else {
          clearMobileAwayTimer(row.id);
          displayedStateByDevice.set(row.id, "away");
        }
      }
    }

    // Removals (expired, revoked, deleted) take effect immediately with no delay.
    for (const existingId of [...displayedStateByDevice.keys()]) {
      if (!nextIds.has(existingId)) {
        clearMobileAwayTimer(existingId);
        displayedStateByDevice.delete(existingId);
        activitiesByDevice.delete(existingId);
        inboundSeqByDevice.delete(existingId);
      }
    }

    rebuildSnapshot();
    notifyListListeners();
  }

  function handleActivity(rawData: string): void {
    if (disposed || !deviceTracker.supported) return;
    const result = parsePresenceActivityServerPayload(parseJsonData(rawData));
    if (result.status !== "apply") return;
    const payload: PresenceActivityServerPayload = result.data;
    const current = deviceTracker.current;
    if (current === null || payload.deviceId === current.selfId) return;
    const row = current.devices.find((d) => d.id === payload.deviceId);
    if (!row || row.state !== "online" || isMobilePresenceDeviceKind(row.kind)) return;
    if (getOrCreateInboundSeq(payload.deviceId).accept(payload.seq) !== "apply") return;

    if (payload.mode === "idle" || payload.target === null) {
      activitiesByDevice.delete(payload.deviceId);
    } else {
      activitiesByDevice.set(payload.deviceId, {
        surface: payload.surface,
        target: payload.target,
        mode: payload.mode,
      });
    }
    rebuildSnapshot();
    notifyListListeners();
  }

  function handleAudience(rawData: string): void {
    if (disposed || !deviceTracker.supported) return;
    const result = parsePresenceAudiencePayload(parseJsonData(rawData));
    if (result.status !== "apply") return;
    if (result.data.enabled) {
      audienceTargets.add(result.data.target);
    } else {
      audienceTargets.delete(result.data.target);
    }
    for (const listener of [...audienceListeners]) {
      listener(result.data);
    }
  }

  function handleCursor(rawData: string): void {
    if (disposed || !deviceTracker.supported) return;
    const result = parsePresenceCursorServerPayload(parseJsonData(rawData));
    if (result.status !== "apply") return;
    const current = deviceTracker.current;
    if (current === null || result.data.deviceId === current.selfId) return;
    if (getOrCreateInboundSeq(result.data.deviceId).accept(result.data.seq) !== "apply") return;
    // Direct delivery — never touches `snapshot` or `listListeners`.
    for (const listener of [...cursorListeners]) {
      listener(result.data);
    }
  }

  function handleClick(rawData: string): void {
    if (disposed || !deviceTracker.supported) return;
    const result = parsePresenceClickServerPayload(parseJsonData(rawData));
    if (result.status !== "apply") return;
    const current = deviceTracker.current;
    if (current === null || result.data.deviceId === current.selfId) return;
    if (getOrCreateInboundSeq(result.data.deviceId).accept(result.data.seq) !== "apply") return;
    // Direct delivery — never touches `snapshot` or `listListeners`.
    for (const listener of [...clickListeners]) {
      listener(result.data);
    }
  }

  let release: (() => void) | undefined;
  function attach(next: ServerEventStream): () => void {
    if (disposed) return () => {};
    release?.();
    stream = next;
    const unsubs = [
      next.state.subscribe(() => {
        if (stream === next && next.state.get() !== "open") resetSocketState(true);
      }),
      next.on(PRESENCE_EVENTS.devices, handleDevices),
      next.on(PRESENCE_EVENTS.activity, handleActivity),
      next.on(PRESENCE_EVENTS.audience, handleAudience),
      next.on(PRESENCE_EVENTS.cursor, handleCursor),
      next.on(PRESENCE_EVENTS.click, handleClick),
    ];
    const detach = () => {
      if (release !== detach) return;
      release = undefined;
      stream = undefined;
      for (const unsub of unsubs) unsub();
      resetSocketState(!disposed);
    };
    release = detach;
    return detach;
  }
  if (options.stream) attach(options.stream);

  return {
    attach,
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listListeners.add(listener);
      return () => {
        listListeners.delete(listener);
      };
    },
    isSupported: () => deviceTracker.supported,
    isSender: () => senderActive,
    setSender(active) {
      if (disposed || senderActive === active) return;
      senderActive = active;
      cancelPendingActivity();
      for (const listener of [...senderListeners]) {
        listener(active);
      }
    },
    suspendActivity() {
      // Never send a delayed non-idle transition from a background window. A
      // release can still drain safely and must survive a blur while throttled.
      if (pendingActivity?.mode === "idle") return;
      const last = lastSentActivity;
      const switched = pendingActivity && pendingActivity.target !== last?.target;
      cancelPendingActivity();
      if (last && last.mode !== "idle" && (last.mode !== "viewing" || switched)) {
        submitActivity({ surface: last.surface, target: null, mode: "idle" });
      }
    },
    subscribeSender(listener) {
      senderListeners.add(listener);
      return () => {
        senderListeners.delete(listener);
      };
    },
    getAudienceTargets: () => audienceTargets,
    subscribeAudience(listener) {
      audienceListeners.add(listener);
      return () => {
        audienceListeners.delete(listener);
      };
    },
    subscribeCursor(listener) {
      cursorListeners.add(listener);
      return () => {
        cursorListeners.delete(listener);
      };
    },
    subscribeClick(listener) {
      clickListeners.add(listener);
      return () => {
        clickListeners.delete(listener);
      };
    },
    canSendPointer: (target) =>
      canEmitOnSocket() && canEmitPresencePointer(audienceTargets, target),
    setActivity: (input) => submitActivity(input),
    notifyEditingInput: (surface, target) =>
      submitActivity({ surface, target, mode: "editing" }),
    sendCursor(input) {
      const candidate = input.visible
        ? {
          v: PRESENCE_PROTOCOL_VERSION,
          seq: 1,
          surface: input.surface,
          target: input.target,
          anchor: input.anchor,
          point: input.point,
          visible: true as const,
        }
        : createCursorHiddenClientPayload(1, input.surface, input.target);
      const check = parsePresenceCursorClientPayload(candidate);
      if (check.status !== "apply") return false;
      if (!canEmitOnSocket()) return false;
      if (check.data.visible && !canEmitPresencePointer(audienceTargets, check.data.target)) {
        return false;
      }
      if (!rateLimiter.tryConsume("cursor", now())) return false;
      const seq = outboundSeq.next();
      const payload = check.data.visible
        ? {
          v: PRESENCE_PROTOCOL_VERSION,
          seq,
          surface: check.data.surface,
          target: check.data.target,
          anchor: check.data.anchor,
          point: check.data.point,
          visible: true as const,
        }
        : createCursorHiddenClientPayload(seq, check.data.surface, check.data.target);
      return sendFrame({ event: PRESENCE_EVENTS.cursor, data: payload });
    },
    sendCursorHidden(surface, target) {
      if (!canEmitOnSocket()) return false;
      const check = parsePresenceCursorClientPayload(
        createCursorHiddenClientPayload(1, surface, target),
      );
      if (check.status !== "apply") return false;
      if (!rateLimiter.tryConsume("cursor", now())) return false;
      return sendFrame({
        event: PRESENCE_EVENTS.cursor,
        data: createCursorHiddenClientPayload(outboundSeq.next(), check.data.surface, check.data.target),
      });
    },
    sendClick(input) {
      const check = parsePresenceClickClientPayload({
        v: PRESENCE_PROTOCOL_VERSION,
        seq: 1,
        surface: input.surface,
        target: input.target,
        anchor: input.anchor,
        point: input.point,
      });
      if (check.status !== "apply") return false;
      if (!canEmitOnSocket()) return false;
      if (!canEmitPresencePointer(audienceTargets, check.data.target)) return false;
      if (!rateLimiter.tryConsume("click", now())) return false;
      return sendFrame({
        event: PRESENCE_EVENTS.click,
        data: {
          v: PRESENCE_PROTOCOL_VERSION,
          seq: outboundSeq.next(),
          surface: check.data.surface,
          target: check.data.target,
          anchor: check.data.anchor,
          point: check.data.point,
        },
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      release?.();
      resetSocketState(false);
      listListeners.clear();
      senderListeners.clear();
      audienceListeners.clear();
      cursorListeners.clear();
      clickListeners.clear();
      if (ownsStream) {
        options.stream?.close();
      }
    },
  };
}
