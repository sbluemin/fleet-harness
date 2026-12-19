/**
 * Shared window-level presence pointer controller.
 *
 * - Zero React dependency and zero product-specific DOM selectors.
 * - Explicitly registers/unregisters real `Element`s for allowed `(target, anchor)` pairs.
 * - Never attaches global pointer listeners on unregistered screens.
 * - Raw `pointermove` only buffers the latest coordinates (no layout reads). Every ~84ms,
 *   the latest pending move is validated against live layout/occlusion and emitted once.
 *   A pending `pointerleave` (hidden) replaces any buffered move.
 * - Outbound clicks use the real `click` event with a 250ms minimum interval.
 * - Outbound callbacks omit `seq`; the connection layer stamps shared `seq`.
 * - Inbound cursors/clicks require a matching non-null `localTarget`.
 * - Idle state schedules zero `requestAnimationFrame` callbacks and zero scroll/resize listeners.
 */

import {
  PRESENCE_RATE_LIMITS,
  PRESENCE_TIMINGS,
  canEmitPresencePointer,
  isAllowedPresenceTargetAnchor,
  isPresenceOpaqueId,
  isPresenceSurface,
  isSamePresenceTarget,
  type PresenceClickServerPayload,
  type PresenceCursorServerPayload,
  type PresencePoint,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import {
  createPresenceSeqTracker,
  type PresenceSeqTracker,
} from "@fleet-console/protocol/foundation/presence/state";
import {
  clientToNormalizedPoint,
  createCursorElement,
  createOverlayRoot,
  createRippleElement,
  isExcludedPresenceElement,
  isPointDisplayable,
  normalizedPointToClient,
  RIPPLE_DURATION_MS,
  updateCursorLabel,
  updateRipple,
  type PresenceClientPoint,
  type PresenceHitCheckTarget,
  type PresenceRectLike,
} from "./presence-pointer-dom.js";

export {
  clientToNormalizedPoint,
  isExcludedPresenceElement,
  normalizedPointToClient,
  type PresenceClientPoint,
  type PresenceRectLike,
};

/** Outbound cursor payload without `seq` (connection layer stamps shared `seq`). */
export interface PresenceCursorOutboundVisible {
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly anchor: string;
  readonly point: PresencePoint;
  readonly visible: true;
}

export interface PresenceCursorOutboundHidden {
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly visible: false;
}

export type PresenceCursorOutbound = PresenceCursorOutboundVisible | PresenceCursorOutboundHidden;

/** Outbound click payload without `seq` (connection layer stamps shared `seq`). */
export interface PresenceClickOutbound {
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly anchor: string;
  readonly point: PresencePoint;
}

export interface PresenceAnchorRegistration extends PresenceHitCheckTarget {
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly anchor: string;
}

export interface PresencePointerStats {
  readonly registeredAnchors: number;
  readonly activeCursors: number;
  readonly activeRipples: number;
  readonly hasScheduledFrame: boolean;
  readonly hasScrollResizeListeners: boolean;
  readonly outgoingListeners: number;
}

export interface PresencePointerControllerOptions {
  readonly onEmitCursor?: (payload: PresenceCursorOutbound) => void;
  readonly onEmitClick?: (payload: PresenceClickOutbound) => void;
  readonly getDeviceLabel?: (deviceId: string) => string | null;
  readonly getDeviceColor?: (deviceId: string) => string | null;
  readonly overlayParent?: Element | null;
  readonly zIndex?: number;
  readonly window?: Window;
  readonly document?: Document;
  readonly now?: () => number;
  readonly setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>;
  readonly clearTimeout?: (id: ReturnType<typeof globalThis.setTimeout>) => void;
  readonly requestAnimationFrame?: (cb: (ts: number) => void) => number;
  readonly cancelAnimationFrame?: (id: number) => void;
  readonly prefersReducedMotion?: () => boolean;
}

export interface PresencePointerController {
  registerAnchor(registration: PresenceAnchorRegistration): () => void;
  beginPanelExit(): void;
  cancelPanelExits(shouldRemove?: (anchor: PresenceAnchorRegistration, deviceId: string) => boolean): void;
  setLocalTarget(target: string | null): void;
  setAudienceTargets(targets: Iterable<string>): void;
  applyCursor(payload: PresenceCursorServerPayload): boolean;
  applyClick(payload: PresenceClickServerPayload): boolean;
  removeDevice(deviceId: string): void;
  clearAll(): void;
  getStats(): PresencePointerStats;
  destroy(): void;
}

interface RegisteredEntry {
  readonly key: string;
  readonly registration: PresenceAnchorRegistration;
  listenersAttached: boolean;
  readonly onPointerMove: (ev: Event) => void;
  readonly onClick: (ev: Event) => void;
  readonly onPointerLeave: () => void;
}

type PendingOutgoing =
  | { readonly kind: "move"; readonly entry: RegisteredEntry; readonly clientX: number; readonly clientY: number }
  | { readonly kind: "hidden"; readonly surface: PresenceSurface; readonly target: string };

interface RemoteCursorState {
  readonly deviceId: string;
  target: string;
  anchor: string;
  point: PresencePoint;
  currentX: number;
  currentY: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  lerpStartMs: number | null;
  lastMoveAtMs: number;
  fade: { startMs: number; fromOpacity: number; fromScale: number; leaving: boolean } | null;
  exitAnchor: PresenceAnchorRegistration | null;
  pressStartMs: number | null;
  opacity: number;
  scale: number;
  staleTimer: ReturnType<typeof globalThis.setTimeout> | null;
  node: HTMLDivElement | null;
}

interface ClickRippleState {
  readonly id: number;
  readonly deviceId: string;
  readonly target: string;
  readonly anchor: string;
  readonly point: PresencePoint;
  readonly startMs: number;
  readonly reducedMotion: boolean;
  timer: ReturnType<typeof globalThis.setTimeout> | null;
  node: HTMLDivElement | null;
}

const APPEAR_MS = 140;
const PRESS_MS = 320;
const CURSOR_MIN_INTERVAL_MS = Math.ceil(PRESENCE_RATE_LIMITS.cursor.minIntervalMs); // 84ms
const CLICK_MIN_INTERVAL_MS = PRESENCE_RATE_LIMITS.click.minIntervalMs; // 250ms

const makeAnchorKey = (target: string, anchor: string) => `${target}\0${anchor}`;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
const noop = () => {};

export function createPresencePointerController(
  options: PresencePointerControllerOptions = {},
): PresencePointerController {
  const win = options.window ?? (typeof window !== "undefined" ? window : undefined);
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  const now = options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  const setTimer = options.setTimeout ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
  const clearTimer = options.clearTimeout ?? ((id) => globalThis.clearTimeout(id));
  const reqFrame = options.requestAnimationFrame
    ?? (win && typeof win.requestAnimationFrame === "function" ? (cb: (ts: number) => void) => win.requestAnimationFrame(cb) : undefined);
  const cancelFrame = options.cancelAnimationFrame
    ?? (win && typeof win.cancelAnimationFrame === "function" ? (id: number) => win.cancelAnimationFrame(id) : undefined);

  const reducedMotionQuery = !options.prefersReducedMotion && win && typeof win.matchMedia === "function"
    ? win.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  const isReducedMotion = () => options.prefersReducedMotion ? options.prefersReducedMotion() : reducedMotionQuery?.matches === true;

  let destroyed = false;
  let localTarget: string | null = null;
  let audienceTargets = new Set<string>();
  let nextRippleId = 1;

  const entriesByKey = new Map<string, Set<RegisteredEntry>>();
  const allEntries = new Set<RegisteredEntry>();
  const cursors = new Map<string, RemoteCursorState>();
  const ripples = new Map<number, ClickRippleState>();
  const seqByDevice = new Map<string, PresenceSeqTracker>();

  // Outbound pacing: raw pointermove is buffered without layout reads and flushed at ~84ms intervals.
  let pendingOutgoing: PendingOutgoing | null = null;
  let cursorFlushTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let lastCursorEmitAtMs = -Infinity;
  let lastClickEmitAtMs = -Infinity;
  let lastOutgoingVisible: PresenceCursorOutboundVisible | null = null;

  let rafId: number | null = null;
  let reprojectPending = false;
  let scrollResizeAttached = false;
  let layoutObserver: MutationObserver | undefined;
  let overlayRoot: HTMLDivElement | null = null;

  function ensureOverlay(): HTMLDivElement | null {
    if (overlayRoot) return overlayRoot;
    if (!doc || typeof doc.createElement !== "function") return null;
    const parent = options.overlayParent ?? doc.body ?? null;
    if (!parent) return null;
    overlayRoot = createOverlayRoot(doc, parent, options.zIndex);
    return overlayRoot;
  }

  function resolveUniqueRegistration(target: string, anchor: string): PresenceAnchorRegistration | null {
    const set = entriesByKey.get(makeAnchorKey(target, anchor));
    if (!set) return null;
    let found: PresenceAnchorRegistration | null = null;
    for (const entry of set) {
      if (!entry.registration.element.isConnected) continue;
      if (found !== null) return null;
      found = entry.registration;
    }
    return found;
  }

  function getSeqTracker(deviceId: string): PresenceSeqTracker {
    let tracker = seqByDevice.get(deviceId);
    if (!tracker) {
      tracker = createPresenceSeqTracker(0);
      seqByDevice.set(deviceId, tracker);
    }
    return tracker;
  }

  // -------------------------------------------------------------------------
  // Outbound listeners & paced emission (no layout read on raw pointermove)
  // -------------------------------------------------------------------------

  function shouldListenOutgoing(reg: PresenceAnchorRegistration): boolean {
    if (destroyed || doc?.hidden === true) return false;
    if (!options.onEmitCursor && !options.onEmitClick) return false;
    if (localTarget === null || !isSamePresenceTarget(localTarget, reg.target)) return false;
    return canEmitPresencePointer(audienceTargets, reg.target);
  }

  function syncEntryListener(entry: RegisteredEntry): void {
    const attach = shouldListenOutgoing(entry.registration);
    if (attach && !entry.listenersAttached) {
      entry.registration.element.addEventListener("pointermove", entry.onPointerMove, { passive: true });
      entry.registration.element.addEventListener("click", entry.onClick, { passive: true });
      entry.registration.element.addEventListener("pointerleave", entry.onPointerLeave, { passive: true });
      entry.listenersAttached = true;
    } else if (!attach && entry.listenersAttached) {
      entry.registration.element.removeEventListener("pointermove", entry.onPointerMove);
      entry.registration.element.removeEventListener("click", entry.onClick);
      entry.registration.element.removeEventListener("pointerleave", entry.onPointerLeave);
      entry.listenersAttached = false;
    }
  }

  function syncAllOutgoingListeners(): void {
    for (const entry of allEntries) syncEntryListener(entry);
  }

  function cancelOutgoingFlush(): void {
    pendingOutgoing = null;
    if (cursorFlushTimer !== null) {
      clearTimer(cursorFlushTimer);
      cursorFlushTimer = null;
    }
  }

  function emitCursorSample(sample: PresenceCursorOutbound): void {
    if (!options.onEmitCursor || !canEmitPresencePointer(audienceTargets, sample.target)) return;
    lastCursorEmitAtMs = now();
    if (sample.visible) {
      lastOutgoingVisible = sample;
    } else if (lastOutgoingVisible?.target === sample.target) {
      lastOutgoingVisible = null;
    }
    options.onEmitCursor(sample);
  }

  function flushPendingOutgoing(): void {
    cursorFlushTimer = null;
    if (destroyed || !pendingOutgoing) return;
    const item = pendingOutgoing;
    pendingOutgoing = null;

    if (item.kind === "hidden") {
      if (lastOutgoingVisible?.target === item.target) {
        emitCursorSample({ surface: item.surface, target: item.target, visible: false });
      }
      return;
    }

    const reg = item.entry.registration;
    if (!shouldListenOutgoing(reg) || !options.onEmitCursor) return;
    const unique = resolveUniqueRegistration(reg.target, reg.anchor);
    if (
      !Number.isFinite(item.clientX)
      || !Number.isFinite(item.clientY)
      || !unique
      || unique.element !== reg.element
    ) {
      if (lastOutgoingVisible?.target === reg.target) {
        emitCursorSample({ surface: reg.surface, target: reg.target, visible: false });
      }
      return;
    }
    const point = clientToNormalizedPoint(item.clientX, item.clientY, reg.element.getBoundingClientRect());
    if (!point || !isPointDisplayable(item.clientX, item.clientY, reg, overlayRoot, doc, win)) {
      if (lastOutgoingVisible?.target === reg.target) {
        emitCursorSample({ surface: reg.surface, target: reg.target, visible: false });
      }
      return;
    }
    emitCursorSample({ surface: reg.surface, target: reg.target, anchor: reg.anchor, point, visible: true });
  }

  function scheduleOutgoingFlush(): void {
    if (cursorFlushTimer !== null || !pendingOutgoing) return;
    const elapsed = now() - lastCursorEmitAtMs;
    const waitMs = elapsed >= CURSOR_MIN_INTERVAL_MS
      ? CURSOR_MIN_INTERVAL_MS
      : Math.max(1, Math.ceil(CURSOR_MIN_INTERVAL_MS - elapsed));
    cursorFlushTimer = setTimer(flushPendingOutgoing, waitMs);
  }

  function handlePointerMove(entry: RegisteredEntry, ev: Event): void {
    if (!shouldListenOutgoing(entry.registration) || !options.onEmitCursor) return;
    const pe = ev as PointerEvent;
    if (pe.pointerType === "touch") return;
    pendingOutgoing = { kind: "move", entry, clientX: pe.clientX, clientY: pe.clientY };
    scheduleOutgoingFlush();
  }

  function handlePointerLeave(entry: RegisteredEntry): void {
    if (!options.onEmitCursor) return;
    const reg = entry.registration;
    // Hidden always replaces any buffered move sample.
    if (lastOutgoingVisible?.target === reg.target || pendingOutgoing?.kind === "move") {
      pendingOutgoing = { kind: "hidden", surface: reg.surface, target: reg.target };
      scheduleOutgoingFlush();
    }
  }

  function handleClick(entry: RegisteredEntry, ev: Event): void {
    const reg = entry.registration;
    if (!shouldListenOutgoing(reg) || !options.onEmitClick) return;
    const currentMs = now();
    if (currentMs - lastClickEmitAtMs < CLICK_MIN_INTERVAL_MS) return;

    const me = ev as PointerEvent;
    if (me.pointerType === "touch" || me.detail === 0) return;
    if (!Number.isFinite(me.clientX) || !Number.isFinite(me.clientY)) return;
    const unique = resolveUniqueRegistration(reg.target, reg.anchor);
    if (!unique || unique.element !== reg.element) return;
    const point = clientToNormalizedPoint(me.clientX, me.clientY, reg.element.getBoundingClientRect());
    if (!point || !isPointDisplayable(me.clientX, me.clientY, reg, overlayRoot, doc, win)) return;

    lastClickEmitAtMs = currentMs;
    options.onEmitClick({ surface: reg.surface, target: reg.target, anchor: reg.anchor, point });
  }

  // -------------------------------------------------------------------------
  // Scroll / resize re-projection (attached only while marks exist)
  // -------------------------------------------------------------------------

  function onScrollOrResize(): void {
    if (destroyed) return;
    if (cursors.size === 0 && ripples.size === 0) {
      syncScrollResizeListeners();
      return;
    }
    reprojectPending = true;
    ensureFrameScheduled();
  }

  function syncScrollResizeListeners(): void {
    const needed = !destroyed && (cursors.size > 0 || ripples.size > 0);
    if (!needed) reprojectPending = false;
    if (rafId !== null && !hasActiveAnimation()) stopFrame();
    if (!win) return;
    if (needed && !scrollResizeAttached) {
      win.addEventListener("scroll", onScrollOrResize, { capture: true, passive: true });
      win.addEventListener("resize", onScrollOrResize, { passive: true });
      // Menus, virtualized rows and collapsed sections can invalidate a stationary point
      // without scrolling. Observe only while marks exist and ignore our own DOM writes.
      if (doc?.body && typeof MutationObserver !== "undefined") {
        layoutObserver = new MutationObserver(records => {
          if (records.some(record => record.attributeName === "lang")) {
            for (const state of cursors.values()) {
              if (state.node) updateCursorLabel(state.node, options.getDeviceLabel?.(state.deviceId) ?? null);
            }
          }
          if (records.some(record => record.attributeName !== "lang" && !overlayRoot?.contains(record.target))) {
            onScrollOrResize();
          }
        });
        layoutObserver.observe(doc.documentElement, { attributeFilter: ["lang"] });
        layoutObserver.observe(doc.body, {
          subtree: true, childList: true, attributeFilter: ["hidden", "open", "aria-expanded", "inert"],
        });
      }
      scrollResizeAttached = true;
    } else if (!needed && scrollResizeAttached) {
      win.removeEventListener("scroll", onScrollOrResize, { capture: true });
      win.removeEventListener("resize", onScrollOrResize);
      layoutObserver?.disconnect();
      layoutObserver = undefined;
      scrollResizeAttached = false;
    }
  }

  // -------------------------------------------------------------------------
  // Remote cursor & ripple lifecycle
  // -------------------------------------------------------------------------

  function updateCursorStyle(state: RemoteCursorState): void {
    if (!state.node) return;
    const scale = state.scale === 1 ? "" : ` scale(${state.scale})`;
    state.node.style.transform = `translate3d(${state.currentX}px, ${state.currentY}px, 0)${scale}`;
    state.node.style.opacity = String(state.opacity);
  }

  function removeCursorState(deviceId: string): void {
    const state = cursors.get(deviceId);
    if (!state) return;
    if (state.staleTimer !== null) {
      clearTimer(state.staleTimer);
      state.staleTimer = null;
    }
    state.node?.remove();
    cursors.delete(deviceId);
    syncScrollResizeListeners();
  }

  function removeRippleState(id: number): void {
    const state = ripples.get(id);
    if (!state) return;
    if (state.timer !== null) {
      clearTimer(state.timer);
      state.timer = null;
    }
    state.node?.remove();
    ripples.delete(id);
    syncScrollResizeListeners();
  }

  function fadeCursor(state: RemoteCursorState): void {
    if (state.staleTimer !== null) clearTimer(state.staleTimer);
    state.staleTimer = null;
    if (isReducedMotion() || !reqFrame) {
      removeCursorState(state.deviceId);
    } else if (!state.fade?.leaving) {
      state.fade = { startMs: now(), fromOpacity: state.opacity, fromScale: state.scale, leaving: true };
      ensureFrameScheduled();
    }
  }

  function scheduleStaleTimer(state: RemoteCursorState): void {
    if (state.staleTimer !== null) clearTimer(state.staleTimer);
    state.staleTimer = setTimer(() => {
      if (!destroyed) fadeCursor(state);
    }, PRESENCE_TIMINGS.cursorStaleHideMs);
  }

  function resolveInboundClientPoint(target: string, anchor: string, point: PresencePoint): PresenceClientPoint | null {
    const reg = resolveUniqueRegistration(target, anchor);
    return reg ? projectPoint(reg, point) : null;
  }

  function projectPoint(reg: PresenceAnchorRegistration, point: PresencePoint): PresenceClientPoint | null {
    const client = normalizedPointToClient(point, reg.element.getBoundingClientRect());
    if (!client || !isPointDisplayable(client.x, client.y, reg, overlayRoot, doc, win)) return null;
    return client;
  }

  function reprojectVisibleMarks(): void {
    for (const [deviceId, state] of cursors) {
      if (state.exitAnchor) continue; // Validated on each exit frame, never moved to a different anchor.
      const client = resolveInboundClientPoint(state.target, state.anchor, state.point);
      if (!client) {
        removeCursorState(deviceId);
        continue;
      }
      state.toX = client.x;
      state.toY = client.y;
      if (state.lerpStartMs === null) {
        state.currentX = client.x;
        state.currentY = client.y;
        updateCursorStyle(state);
      }
    }

    for (const [id, ripple] of ripples) {
      const client = resolveInboundClientPoint(ripple.target, ripple.anchor, ripple.point);
      if (!client) {
        removeRippleState(id);
        continue;
      }
      if (ripple.node) ripple.node.style.transform = `translate3d(${client.x}px, ${client.y}px, 0)`;
    }
  }

  function hasActiveAnimation(): boolean {
    if (reprojectPending) return true;
    for (const state of cursors.values()) {
      if (state.lerpStartMs !== null || state.fade || state.pressStartMs !== null) return true;
    }
    for (const ripple of ripples.values()) {
      if (!ripple.reducedMotion) return true;
    }
    return false;
  }

  function stopFrame(): void {
    if (rafId !== null && cancelFrame) cancelFrame(rafId);
    rafId = null;
  }

  function onAnimationFrame(): void {
    rafId = null;
    if (destroyed) return;
    const currentMs = now();

    if (reprojectPending) {
      reprojectPending = false;
      reprojectVisibleMarks();
    }

    for (const [deviceId, state] of cursors) {
      let dirty = false;
      if (state.lerpStartMs !== null) {
        const t = Math.min(1, Math.max(0, currentMs - state.lerpStartMs) / PRESENCE_TIMINGS.cursorLerpMs);
        const eased = easeOutCubic(t);
        state.currentX = state.fromX + (state.toX - state.fromX) * eased;
        state.currentY = state.fromY + (state.toY - state.fromY) * eased;
        dirty = true;
        if (t >= 1 || Math.hypot(state.toX - state.currentX, state.toY - state.currentY) < PRESENCE_TIMINGS.cursorSnapEpsilonPx) {
          state.currentX = state.toX;
          state.currentY = state.toY;
          state.lerpStartMs = null;
        }
      }
      if (state.fade) {
        const { startMs, fromOpacity, fromScale, leaving } = state.fade;
        const duration = leaving ? PRESENCE_TIMINGS.cursorFadeOutMs : APPEAR_MS;
        const t = Math.min(1, Math.max(0, currentMs - startMs) / duration);
        if ((leaving && t >= 1) || (state.exitAnchor && !canFinishExit(state, state.exitAnchor))) {
          removeCursorState(deviceId);
          continue;
        }
        const eased = leaving ? t * t * (3 - 2 * t) : easeOutCubic(t);
        state.opacity = fromOpacity + ((leaving ? 0 : 1) - fromOpacity) * eased;
        state.scale = leaving ? fromScale * (1 - 0.3 * eased) : fromScale + (1 - fromScale) * eased;
        if (t >= 1) state.fade = null;
        dirty = true;
      }
      if (state.pressStartMs !== null) {
        const t = Math.min(1, (currentMs - state.pressStartMs) / PRESS_MS);
        const depth = t < 0.4 ? easeOutCubic(t / 0.4) : 1 - easeOutCubic((t - 0.4) / 0.6);
        setPress(state, depth);
        if (t >= 1) state.pressStartMs = null;
      }
      if (dirty) updateCursorStyle(state);
    }

    for (const [id, ripple] of ripples) {
      if (ripple.reducedMotion) continue;
      const elapsed = currentMs - ripple.startMs;
      if (elapsed >= RIPPLE_DURATION_MS) removeRippleState(id);
      else if (ripple.node) updateRipple(ripple.node, elapsed);
    }

    if (hasActiveAnimation()) ensureFrameScheduled();
  }

  function ensureFrameScheduled(): void {
    if (destroyed || rafId !== null || !reqFrame || !hasActiveAnimation()) return;
    rafId = reqFrame(onAnimationFrame);
  }

  function setPress(state: RemoteCursorState, depth: number): void {
    const arrow = state.node?.children[0] as SVGSVGElement | undefined;
    if (arrow?.tagName.toLowerCase() === "svg") arrow.style.transform = depth ? `scale(${1 - 0.22 * depth})` : "";
  }

  function atTip(state: RemoteCursorState, point: PresenceClientPoint): boolean {
    return Math.hypot(point.x - state.currentX, point.y - state.currentY) < PRESENCE_TIMINGS.cursorSnapEpsilonPx;
  }

  function canFinishExit(state: RemoteCursorState, anchor: PresenceAnchorRegistration): boolean {
    if (doc?.hidden || isReducedMotion() || !anchor.element.isConnected) return false;
    const point = projectPoint(anchor, state.point);
    return !!point && atTip(state, point);
  }

  // Retain only the outgoing visual. The old panel releases its input bindings immediately.
  function beginPanelExit(): void {
    for (const state of cursors.values()) {
      const anchor = resolveUniqueRegistration(state.target, state.anchor);
      if (!anchor || !canFinishExit(state, anchor)) continue;
      state.exitAnchor = anchor;
      state.lerpStartMs = null;
      fadeCursor(state);
    }
  }

  function cancelPanelExits(shouldRemove?: (anchor: PresenceAnchorRegistration, deviceId: string) => boolean): void {
    for (const [id, state] of cursors) {
      if (state.exitAnchor && (!shouldRemove || shouldRemove(state.exitAnchor, id))) removeCursorState(id);
    }
  }

  function clearMarksForDisallowedTargets(): void {
    for (const [deviceId, state] of cursors) {
      if (!state.exitAnchor && (localTarget === null || !isSamePresenceTarget(localTarget, state.target))) removeCursorState(deviceId);
    }
    for (const [id, ripple] of ripples) {
      if (localTarget === null || !isSamePresenceTarget(localTarget, ripple.target)) removeRippleState(id);
    }
    if (!hasActiveAnimation()) stopFrame();
  }

  function onVisibilityChange(): void {
    if (doc?.hidden) clearAll();
    syncAllOutgoingListeners();
  }

  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  function registerAnchor(registration: PresenceAnchorRegistration): () => void {
    if (
      destroyed
      || !isPresenceSurface(registration.surface)
      || !isPresenceOpaqueId(registration.target)
      || !isPresenceOpaqueId(registration.anchor)
      || !isAllowedPresenceTargetAnchor(registration.target, registration.anchor)
    ) {
      return noop;
    }

    const key = makeAnchorKey(registration.target, registration.anchor);
    const entry: RegisteredEntry = {
      key,
      registration,
      listenersAttached: false,
      onPointerMove: (ev) => handlePointerMove(entry, ev),
      onClick: (ev) => handleClick(entry, ev),
      onPointerLeave: () => handlePointerLeave(entry),
    };

    let set = entriesByKey.get(key);
    if (!set) {
      set = new Set();
      entriesByKey.set(key, set);
    }
    set.add(entry);
    allEntries.add(entry);
    syncEntryListener(entry);

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      if (entry.listenersAttached) {
        registration.element.removeEventListener("pointermove", entry.onPointerMove);
        registration.element.removeEventListener("click", entry.onClick);
        registration.element.removeEventListener("pointerleave", entry.onPointerLeave);
        entry.listenersAttached = false;
      }
      if (pendingOutgoing?.kind === "move" && pendingOutgoing.entry === entry) {
        cancelOutgoingFlush();
      }
      allEntries.delete(entry);
      const bucket = entriesByKey.get(key);
      if (bucket) {
        bucket.delete(entry);
        if (bucket.size === 0) entriesByKey.delete(key);
      }
      if (lastOutgoingVisible?.target === registration.target && lastOutgoingVisible.anchor === registration.anchor
        && !pendingOutgoing) {
        handlePointerLeave(entry);
      }
      if (!resolveUniqueRegistration(registration.target, registration.anchor)) {
        for (const [deviceId, state] of cursors) {
          if (!state.exitAnchor && state.target === registration.target && state.anchor === registration.anchor) removeCursorState(deviceId);
        }
        for (const [id, ripple] of ripples) {
          if (ripple.target === registration.target && ripple.anchor === registration.anchor) removeRippleState(id);
        }
      }
    };
  }

  function setLocalTarget(target: string | null): void {
    if (destroyed) return;
    const normalized = typeof target === "string" && target.length > 0 ? target : null;
    if (normalized === localTarget) return;
    localTarget = normalized;
    cancelOutgoingFlush();
    lastOutgoingVisible = null;
    clearMarksForDisallowedTargets();
    syncAllOutgoingListeners();
  }

  function setAudienceTargets(targets: Iterable<string>): void {
    if (destroyed) return;
    const next = new Set<string>();
    for (const t of targets) {
      if (isPresenceOpaqueId(t)) next.add(t);
    }
    audienceTargets = next;
    if (audienceTargets.size === 0 || (lastOutgoingVisible && !audienceTargets.has(lastOutgoingVisible.target))) {
      lastOutgoingVisible = null;
      cancelOutgoingFlush();
    }
    syncAllOutgoingListeners();
  }

  function applyCursor(payload: PresenceCursorServerPayload): boolean {
    if (destroyed || doc?.hidden === true) return false;
    if (getSeqTracker(payload.deviceId).accept(payload.seq) !== "apply") return false;

    if (!payload.visible) {
      const state = cursors.get(payload.deviceId);
      if (state?.target === payload.target) fadeCursor(state);
      if (!hasActiveAnimation()) stopFrame();
      return true;
    }

    if (
      localTarget === null
      || !isSamePresenceTarget(localTarget, payload.target)
      || !isAllowedPresenceTargetAnchor(payload.target, payload.anchor)
    ) {
      removeCursorState(payload.deviceId);
      return false;
    }

    const client = resolveInboundClientPoint(payload.target, payload.anchor, payload.point);
    if (!client) {
      removeCursorState(payload.deviceId);
      return false;
    }

    cancelPanelExits();
    const currentMs = now();
    const reduced = isReducedMotion() || !reqFrame;
    const existing = cursors.get(payload.deviceId);

    if (!existing) {
      const root = ensureOverlay();
      const node = root && doc
        ? createCursorElement(doc, root, payload.deviceId, options.getDeviceLabel?.(payload.deviceId) ?? null, options.getDeviceColor?.(payload.deviceId) ?? null)
        : null;
      const state: RemoteCursorState = {
        deviceId: payload.deviceId,
        target: payload.target,
        anchor: payload.anchor,
        point: { u: payload.point.u, v: payload.point.v },
        currentX: client.x,
        currentY: client.y,
        fromX: client.x,
        fromY: client.y,
        toX: client.x,
        toY: client.y,
        lerpStartMs: null,
        lastMoveAtMs: currentMs,
        fade: reduced ? null : { startMs: currentMs, fromOpacity: 0, fromScale: 0.55, leaving: false },
        exitAnchor: null,
        pressStartMs: null,
        opacity: reduced ? 1 : 0,
        scale: reduced ? 1 : 0.55,
        staleTimer: null,
        node,
      };
      cursors.set(payload.deviceId, state);
      updateCursorStyle(state);
      if (state.fade) ensureFrameScheduled();
      scheduleStaleTimer(state);
      syncScrollResizeListeners();
      return true;
    }

    const sameElement = existing.target === payload.target && existing.anchor === payload.anchor;
    const shouldLerp = sameElement && !reduced && (currentMs - existing.lastMoveAtMs) < PRESENCE_TIMINGS.cursorJumpResetMs;

    existing.target = payload.target;
    existing.anchor = payload.anchor;
    existing.point = { u: payload.point.u, v: payload.point.v };
    existing.lastMoveAtMs = currentMs;
    if (reduced) {
      existing.fade = null;
      existing.opacity = existing.scale = 1;
    } else if (existing.fade?.leaving) {
      existing.fade = { startMs: currentMs, fromOpacity: existing.opacity, fromScale: existing.scale, leaving: false };
    }
    if (existing.pressStartMs !== null && (reduced || !sameElement || !atTip(existing, client))) {
      existing.pressStartMs = null;
      setPress(existing, 0);
    }

    if (shouldLerp && !atTip(existing, client)) {
      existing.fromX = existing.currentX;
      existing.fromY = existing.currentY;
      existing.toX = client.x;
      existing.toY = client.y;
      existing.lerpStartMs = currentMs;
      ensureFrameScheduled();
    } else {
      existing.currentX = existing.fromX = existing.toX = client.x;
      existing.currentY = existing.fromY = existing.toY = client.y;
      existing.lerpStartMs = null;
      updateCursorStyle(existing);
    }

    scheduleStaleTimer(existing);
    syncScrollResizeListeners();
    return true;
  }

  function applyClick(payload: PresenceClickServerPayload): boolean {
    if (destroyed || doc?.hidden === true) return false;
    if (getSeqTracker(payload.deviceId).accept(payload.seq) !== "apply") return false;
    if (
      localTarget === null
      || !isSamePresenceTarget(localTarget, payload.target)
      || !isAllowedPresenceTargetAnchor(payload.target, payload.anchor)
    ) {
      return false;
    }

    const client = resolveInboundClientPoint(payload.target, payload.anchor, payload.point);
    if (!client) return false;

    cancelPanelExits();
    const id = nextRippleId++;
    const reduced = isReducedMotion() || !reqFrame;
    const startMs = now();
    const cursor = cursors.get(payload.deviceId);
    if (cursor) {
      // The paced cursor stream can lag behind a click. Never press a stale arrow.
      const onTip = !reduced && !cursor.fade?.leaving && cursor.target === payload.target
        && cursor.anchor === payload.anchor && cursor.lerpStartMs === null && atTip(cursor, client);
      if (!onTip && cursor.pressStartMs !== null) setPress(cursor, 0);
      cursor.pressStartMs = onTip ? startMs : null;
    }
    const root = ensureOverlay();
    const node = root && doc
      ? createRippleElement(doc, root, payload.deviceId, client.x, client.y, reduced, options.getDeviceColor?.(payload.deviceId) ?? null)
      : null;
    const state: ClickRippleState = {
      id,
      deviceId: payload.deviceId,
      target: payload.target,
      anchor: payload.anchor,
      point: { u: payload.point.u, v: payload.point.v },
      startMs,
      reducedMotion: reduced,
      timer: null,
      node,
    };
    ripples.set(id, state);
    syncScrollResizeListeners();

    if (reduced) {
      state.timer = setTimer(() => {
        state.timer = null;
        removeRippleState(id);
      }, PRESENCE_TIMINGS.clickRippleMs);
    } else {
      ensureFrameScheduled();
    }
    return true;
  }

  function removeDevice(deviceId: string): void {
    removeCursorState(deviceId);
    for (const [id, ripple] of ripples) {
      if (ripple.deviceId === deviceId) removeRippleState(id);
    }
    seqByDevice.delete(deviceId);
    if (!hasActiveAnimation()) stopFrame();
  }

  function clearAll(): void {
    cancelOutgoingFlush();
    lastOutgoingVisible = null;
    reprojectPending = false;
    stopFrame();
    for (const deviceId of [...cursors.keys()]) removeCursorState(deviceId);
    for (const id of [...ripples.keys()]) removeRippleState(id);
    seqByDevice.clear();
    syncScrollResizeListeners();
  }

  function getStats(): PresencePointerStats {
    let outgoingListeners = 0;
    for (const entry of allEntries) if (entry.listenersAttached) outgoingListeners += 1;
    return {
      registeredAnchors: allEntries.size,
      activeCursors: cursors.size,
      activeRipples: ripples.size,
      hasScheduledFrame: rafId !== null,
      hasScrollResizeListeners: scrollResizeAttached,
      outgoingListeners,
    };
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    clearAll();
    for (const entry of allEntries) {
      if (entry.listenersAttached) {
        entry.registration.element.removeEventListener("pointermove", entry.onPointerMove);
        entry.registration.element.removeEventListener("click", entry.onClick);
        entry.registration.element.removeEventListener("pointerleave", entry.onPointerLeave);
        entry.listenersAttached = false;
      }
    }
    allEntries.clear();
    entriesByKey.clear();
    audienceTargets.clear();
    doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
    syncScrollResizeListeners();
    overlayRoot?.remove();
    overlayRoot = null;
  }

  return {
    registerAnchor,
    beginPanelExit,
    cancelPanelExits,
    setLocalTarget,
    setAudienceTargets,
    applyCursor,
    applyClick,
    removeDevice,
    clearAll,
    getStats,
    destroy,
  };
}
