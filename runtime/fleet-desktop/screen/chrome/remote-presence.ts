/**
 * Pure remote-frame presence target/anchor formatting, viewport content-box geometry,
 * fail-closed sensitive-region/letterbox gating, and scoped layer binding for `RemoteFrameStage`.
 *
 * Lives under `screen/chrome/` with zero React or main-process imports.
 */

import {
  isLoginHandoffAttention,
  type DesktopBrowserChromeSpace,
  type DesktopBrowserChromeTab,
  type DesktopBrowserPresenceRegion,
} from "@fleet-console/protocol/desktop/browser-chrome";
import {
  formatPresenceAnchor,
  formatPresenceTarget,
  type PresencePoint,
} from "@fleet-console/protocol/foundation/presence/contract";

import type { ChromeViewOnly } from "../../bridge/chrome.js";
import {
  contentRect,
  REMOTE_FRAME_ALIGN,
  type CssSize,
  type ViewportBox,
} from "./remote-input.js";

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

export interface RemoteFramePresenceBinding {
  readonly target: string;
  readonly anchor: string;
  activate(mode?: BrowserPresenceActivityMode): void;
  setMode(mode: BrowserPresenceActivityMode): void;
  dispose(): void;
}

export const REMOTE_PRESENCE_ANCHOR = formatPresenceAnchor({ kind: "viewport" }) ?? "viewport";

export function formatRemoteBrowserTabTarget(
  tabId: string | null | undefined,
  pageEpoch: number | null | undefined,
): string | null {
  if (!tabId || typeof pageEpoch !== "number") return null;
  return formatPresenceTarget({ kind: "browser-tab", tabId, pageEpoch });
}

/**
 * Compute the actual drawn content box inside `stageBox` using `REMOTE_FRAME_ALIGN`
 * (`object-fit: contain; object-position: top center`). Returns `null` when geometry is unknown.
 */
export function computeRemoteViewportRect(
  stageBox: ViewportBox | null | undefined,
  cssSize: CssSize | null | undefined,
): ViewportBox | null {
  if (!stageBox || !cssSize) return null;
  if (
    !Number.isFinite(stageBox.x)
    || !Number.isFinite(stageBox.y)
    || !Number.isFinite(stageBox.width)
    || !Number.isFinite(stageBox.height)
    || !Number.isFinite(cssSize.width)
    || !Number.isFinite(cssSize.height)
    || !(stageBox.width > 0 && stageBox.height > 0 && cssSize.width > 0 && cssSize.height > 0)
  ) {
    return null;
  }
  const rect = contentRect(stageBox, cssSize, REMOTE_FRAME_ALIGN);
  if (
    !Number.isFinite(rect.x)
    || !Number.isFinite(rect.y)
    || !Number.isFinite(rect.width)
    || !Number.isFinite(rect.height)
    || !(rect.width > 0 && rect.height > 0)
  ) {
    return null;
  }
  return rect;
}

/**
 * Map viewport client coordinates into normalized `[0, 1] x [0, 1]` coordinates relative to the
 * drawn content rectangle (excluding letterbox margins). Never clamps: returns `null` outside.
 */
export function normalizeRemoteViewportPoint(
  clientX: number,
  clientY: number,
  viewportRect: ViewportBox | null | undefined,
): PresencePoint | null {
  if (!viewportRect || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  if (
    !Number.isFinite(viewportRect.x)
    || !Number.isFinite(viewportRect.y)
    || !Number.isFinite(viewportRect.width)
    || !Number.isFinite(viewportRect.height)
    || !(viewportRect.width > 0 && viewportRect.height > 0)
  ) {
    return null;
  }
  const u = (clientX - viewportRect.x) / viewportRect.width;
  const v = (clientY - viewportRect.y) / viewportRect.height;
  if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v };
}

/**
 * Return `true` when normalized point `(u, v)` falls inside any sensitive/blocked region.
 * Fail-closed: malformed region coordinates also block display.
 */
export function isPointBlockedByPresenceRegions(
  point: PresencePoint,
  regions: readonly DesktopBrowserPresenceRegion[],
): boolean {
  for (const region of regions) {
    if (
      !Number.isFinite(region.x)
      || !Number.isFinite(region.y)
      || !Number.isFinite(region.width)
      || !Number.isFinite(region.height)
      || region.width <= 0
      || region.height <= 0
    ) {
      return true;
    }
    if (
      point.u >= region.x
      && point.u <= region.x + region.width
      && point.v >= region.y
      && point.v <= region.y + region.height
    ) {
      return true;
    }
  }
  return false;
}

export interface RemotePresenceCanShowInput {
  readonly connected: boolean;
  readonly frameVisible: boolean;
  readonly activeTabId: string | null;
  readonly packetTabId: string | null;
  readonly activeTab: DesktopBrowserChromeTab | null;
  readonly viewOnly: ChromeViewOnly | null;
  readonly spaces: readonly DesktopBrowserChromeSpace[];
  readonly spaceId: string;
  readonly cssSize: CssSize | null;
  readonly viewportRect: ViewportBox | null;
  readonly clientX: number;
  readonly clientY: number;
}

/**
 * Fail-closed presence gate for both outbound and inbound remote-frame coordinates.
 * Any missing/stale/blocked metadata, active prompt/dialog/login handoff, letterbox pixel,
 * or sensitive mask region returns `false`.
 */
export function evaluateRemotePresenceCanShowAt(input: RemotePresenceCanShowInput): boolean {
  const {
    connected,
    frameVisible,
    activeTabId,
    packetTabId,
    activeTab,
    viewOnly,
    spaces,
    spaceId,
    cssSize,
    viewportRect,
    clientX,
    clientY,
  } = input;

  if (!connected || !frameVisible || activeTabId === null || packetTabId !== activeTabId) {
    return false;
  }
  if (!activeTab || typeof activeTab.pageEpoch !== "number" || !Number.isSafeInteger(activeTab.pageEpoch) || activeTab.pageEpoch < 0) {
    return false;
  }
  if (activeTab.loading === true) {
    return false;
  }
  if (!cssSize || !(cssSize.width > 0 && cssSize.height > 0)) {
    return false;
  }
  if (!viewportRect || !(viewportRect.width > 0 && viewportRect.height > 0)) {
    return false;
  }
  if (activeTab.dialog) {
    return false;
  }
  if (
    viewOnly?.passwordPrompt
    || viewOnly?.selectPopup
    || viewOnly?.fileChooser
    || (viewOnly?.permissionPrompts?.length ?? 0) > 0
  ) {
    return false;
  }
  for (const space of spaces) {
    if ((space.id === activeTab.spaceId || space.id === spaceId) && isLoginHandoffAttention(space.attention)) {
      return false;
    }
  }

  const mask = activeTab.presenceMask;
  if (!mask || mask.state !== "ready" || mask.pageEpoch !== activeTab.pageEpoch) {
    return false;
  }

  const normalized = normalizeRemoteViewportPoint(clientX, clientY, viewportRect);
  if (!normalized) {
    return false;
  }
  return !isPointBlockedByPresenceRegions(normalized, mask.regions);
}

export interface BindRemoteFramePresenceInput {
  readonly layer: BrowserPresenceSurfaceLayer | null | undefined;
  readonly tabId: string | null | undefined;
  readonly pageEpoch: number | null | undefined;
  readonly stageElement: Element | null | undefined;
  readonly viewportElement: Element | null | undefined;
  readonly clipContainers?: readonly Element[];
  readonly canShowAt?: (clientX: number, clientY: number, element: Element) => boolean;
  readonly matchesHitElement?: (hit: Element, anchorElement: Element) => boolean;
}

/**
 * Register a remote browser tab target and viewport anchor on the shared presence surface layer.
 *
 * - Never activates on bind/mount.
 * - Teardown calls only `off()` and `panel.dispose()`, never disposing `layer`.
 * - Ignores late calls after `dispose()` so tab/window transitions never steal a newer target.
 */
export function bindRemoteFramePresence(
  input: BindRemoteFramePresenceInput,
): RemoteFramePresenceBinding | null {
  const {
    layer,
    tabId,
    pageEpoch,
    stageElement,
    viewportElement,
    clipContainers,
    canShowAt,
    matchesHitElement,
  } = input;
  if (!layer || !stageElement || !viewportElement) return null;
  const target = formatRemoteBrowserTabTarget(tabId, pageEpoch);
  if (!target) return null;

  const panel = layer.registerTarget({
    surface: "browser",
    target,
    element: stageElement,
  });
  const offAnchor = panel.registerAnchor({
    anchor: REMOTE_PRESENCE_ANCHOR,
    element: viewportElement,
    ...(clipContainers ? { clipContainers } : {}),
    ...(canShowAt ? { canShowAt } : {}),
    ...(matchesHitElement ? { matchesHitElement } : {}),
  });

  let disposed = false;

  return {
    target,
    anchor: REMOTE_PRESENCE_ANCHOR,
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
