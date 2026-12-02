import {
  DETACHED_WINDOW_CHROME_ACTIONS,
  type ChromeBridgeActionName,
  type ChromeSurfaceRef,
} from "../../bridge/chrome.js";
import {
  createChromeBridgeRejection,
  type ChromeBridgeCaller,
  type ChromeSurfaceResolver,
  type ResolvedChromeSurface,
} from "./types.js";

/** Stable composite key for indexing surfaces without colliding on colons or slashes. */
export function surfaceRefKey(ref: ChromeSurfaceRef): string {
  return `${ref.connectionId}\0${ref.surfaceId}`;
}

export function sameSurfaceRef(left: ChromeSurfaceRef, right: ChromeSurfaceRef): boolean {
  return left.connectionId === right.connectionId && left.surfaceId === right.surfaceId;
}

/**
 * Authorize a bridge call against the surface registry and caller identity.
 *
 * Rules:
 * 1. A detached window document may ONLY call actions in `DETACHED_WINDOW_CHROME_ACTIONS`
 *    and ONLY for its own single bound `surface`.
 * 2. The target `surface` must currently exist in the resolver (`bridge_rejected:invalid_args` otherwise).
 * 3. A `screen` caller may only act on surfaces belonging to its own `windowId`.
 * 4. A `detached-window` caller must match both `surface.mode === "window"` and `surface.windowId`.
 */
export function authorizeChromeSurfaceCall(
  actionName: ChromeBridgeActionName,
  ref: ChromeSurfaceRef,
  caller: ChromeBridgeCaller,
  resolver: ChromeSurfaceResolver,
): ResolvedChromeSurface {
  if (caller.kind === "detached-window") {
    if (!DETACHED_WINDOW_CHROME_ACTIONS.has(actionName)) {
      throw createChromeBridgeRejection("unauthorized_frame");
    }
    if (!sameSurfaceRef(caller.surface, ref)) {
      throw createChromeBridgeRejection("unauthorized_frame");
    }
  }

  const surface = resolver.find(ref);
  if (!surface) {
    throw createChromeBridgeRejection("invalid_args");
  }

  if (caller.kind === "screen") {
    if (surface.windowId !== caller.windowId) {
      throw createChromeBridgeRejection("unauthorized_frame");
    }
  } else if (surface.mode !== "window" || surface.windowId !== caller.windowId) {
    throw createChromeBridgeRejection("unauthorized_frame");
  }

  return surface;
}

/**
 * Single-active-Console resolver used until the multi-connection roster lands.
 * Answers only for the currently active Console connection and surface; every other ref resolves to `null`.
 */
export interface SingleConsoleSurfaceResolverDeps {
  readonly getActiveSurface: () => ResolvedChromeSurface | null;
}

export function createSingleConsoleSurfaceResolver(
  deps: SingleConsoleSurfaceResolverDeps,
): ChromeSurfaceResolver {
  return {
    find(ref) {
      const active = deps.getActiveSurface();
      if (!active) return null;
      return sameSurfaceRef(active.ref, ref) ? active : null;
    },
  };
}
