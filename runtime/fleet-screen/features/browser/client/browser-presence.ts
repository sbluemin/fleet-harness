import {
  formatPresenceAnchor,
  formatPresenceTarget,
} from "@fleet-console/protocol/foundation/presence/contract";

import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";

export type BrowserPresenceActivityMode = "viewing" | "editing" | "dragging" | "driving";

export interface BrowserPresenceAnchorRegistration {
  readonly anchor: string;
  readonly element: Element;
  readonly clipContainers?: readonly Element[];
  readonly canShowAt?: (clientX: number, clientY: number, element: Element) => boolean;
  readonly matchesHitElement?: (hit: Element, anchorElement: Element) => boolean;
}

export interface BrowserPresenceTargetHandle {
  registerAnchor(registration: BrowserPresenceAnchorRegistration): () => void;
  activate(mode?: BrowserPresenceActivityMode): void;
  setMode(mode: BrowserPresenceActivityMode): void;
  dispose(): void;
}

export interface BrowserPresenceSurfaceLayer {
  registerTarget(input: {
    readonly surface: "browser";
    readonly target: string;
    readonly element: Element;
  }): BrowserPresenceTargetHandle;
}

export type BrowserPresenceSurfaceResolver = (
  store: ServerStore,
  doc: Document,
) => BrowserPresenceSurfaceLayer | null;

export interface BindBrowserTabPresenceInput {
  readonly layer: BrowserPresenceSurfaceLayer | null | undefined;
  readonly tabId: string | null | undefined;
  readonly pageEpoch: number | null | undefined;
  readonly panelElement: Element | null | undefined;
  readonly viewportElement: Element | null | undefined;
  readonly clipContainers?: readonly Element[];
  readonly canShowAt?: (clientX: number, clientY: number, element: Element) => boolean;
  readonly matchesHitElement?: (hit: Element, anchorElement: Element) => boolean;
}

export interface BrowserTabPresenceBinding {
  readonly target: string;
  readonly anchor: string;
  activate(mode?: BrowserPresenceActivityMode): void;
  setMode(mode: BrowserPresenceActivityMode): void;
  dispose(): void;
}

const VIEWPORT_ANCHOR = formatPresenceAnchor({ kind: "viewport" }) ?? "viewport";

let sharedSurfaceResolver: BrowserPresenceSurfaceResolver | null = null;

/**
 * Single integration hook for connecting the shared `getServerStorePresenceSurface(store, document)`
 * layer once merged. Browser surfaces never instantiate `createPresenceSurface` directly.
 */
export function setBrowserPresenceSurfaceResolver(
  resolver: BrowserPresenceSurfaceResolver | null,
): void {
  sharedSurfaceResolver = resolver;
}

/**
 * Resolve the shared window-level presence surface layer for `store` and `doc`.
 * Returns `null` until the shared surface entry is wired, keeping side-by-side panels isolated.
 */
export function resolveBrowserPresenceLayer(
  store: ServerStore | null | undefined,
  doc: Document | null | undefined,
): BrowserPresenceSurfaceLayer | null {
  if (!store || !doc || !sharedSurfaceResolver) return null;
  return sharedSurfaceResolver(store, doc);
}

/**
 * Bind a browser tab target (`tab:<tabId>:<pageEpoch>`) and its `"viewport"` anchor to the shared
 * presence layer.
 *
 * - Never activates on bind/mount (activation is driven by real `pointerdown`/`keydown`/`click`
 *   inside the target or explicit `activate("editing")` on actual remote input).
 * - Teardown calls only `off()` and `panel.dispose()`, never disposing `layer`.
 * - Scoped handle ignores late calls after `dispose()` so tab/window transitions cannot steal
 *   a newer target.
 */
export function bindBrowserTabPresence(
  input: BindBrowserTabPresenceInput,
): BrowserTabPresenceBinding | null {
  const {
    layer,
    tabId,
    pageEpoch,
    panelElement,
    viewportElement,
    clipContainers,
    canShowAt,
    matchesHitElement,
  } = input;
  if (!layer || !panelElement || !viewportElement || !tabId || typeof pageEpoch !== "number") {
    return null;
  }
  const target = formatPresenceTarget({ kind: "browser-tab", tabId, pageEpoch });
  if (!target) return null;

  const panel = layer.registerTarget({
    surface: "browser",
    target,
    element: panelElement,
  });
  const offAnchor = panel.registerAnchor({
    anchor: VIEWPORT_ANCHOR,
    element: viewportElement,
    ...(clipContainers ? { clipContainers } : {}),
    ...(canShowAt ? { canShowAt } : {}),
    ...(matchesHitElement ? { matchesHitElement } : {}),
  });

  let disposed = false;

  return {
    target,
    anchor: VIEWPORT_ANCHOR,
    activate(mode?: BrowserPresenceActivityMode): void {
      if (disposed) return;
      panel.activate(mode);
    },
    setMode(mode: BrowserPresenceActivityMode): void {
      if (disposed) return;
      panel.setMode(mode);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        offAnchor();
      } finally {
        panel.dispose();
      }
    },
  };
}
