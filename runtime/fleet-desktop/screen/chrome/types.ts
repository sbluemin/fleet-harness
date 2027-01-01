/**
 * Integration seam between `screen/slots/**` (screen-dev) and `screen/chrome/**` (chrome-dev).
 *
 * `mountBrowserChrome(host, deps)` never imports a concrete Electron bridge directly — all state,
 * actions, popup layer access (`PopupLayerSlot`), remote frame streaming, and page-area element
 * callbacks are injected.
 */

import type { PopupLayerSlot } from "@fleet-console/screen/slots";

import type { ChromeBridgeClient, ChromeImportSources, ChromeSnapshot, ChromeWindowCommand } from "../../bridge/chrome.js";
import type { ChromePopupPool } from "../slots/popups.js";
import type { RemoteFrameMeta, RemoteFramePacket, RemoteFrameSource } from "./remote-input.js";
import type {
  BrowserPresenceActivityMode,
  BrowserPresenceAnchorRegistration,
  BrowserPresenceSurfaceLayer,
  BrowserPresenceTargetHandle,
} from "./remote-presence.js";

export type {
  BrowserPresenceActivityMode,
  BrowserPresenceAnchorRegistration,
  BrowserPresenceSurfaceLayer,
  BrowserPresenceTargetHandle,
  ChromePopupPool,
  PopupLayerSlot,
  RemoteFrameMeta,
  RemoteFramePacket,
  RemoteFrameSource,
};

/** Popover triggers owned by the chrome surface and portaled into `PopupLayerSlot`. */
export type ChromePopoverRequest =
  | { readonly kind: "menu" }
  | { readonly kind: "spaces" }
  | { readonly kind: "suggestions"; readonly query: string }
  | { readonly kind: "tabs-menu"; readonly x: number; readonly y: number; readonly tabId?: string }
  | { readonly kind: "rail-flyout" };

/** Local modal dialogs and full-page overlays initiated from chrome controls. */
export type ChromeLocalModalRequest =
  | { readonly kind: "switch-profile"; readonly profile: "default" | null }
  | { readonly kind: "clear-profile" }
  | { readonly kind: "import-chrome"; readonly sources: ChromeImportSources }
  | { readonly kind: "annotate" };


/**
 * Dependency bundle passed to `mountBrowserChrome(host, deps)`.
 */
export interface MountBrowserChromeDeps {
  /** Synchronous snapshot getter paired with `subscribe` (`useSyncExternalStore` compatible). */
  readonly getSnapshot: () => ChromeSnapshot;
  /** Subscribe to `chrome.snapshot` updates. Returns unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Fixed action client matching `bridge/chrome.ts` 1:1. */
  readonly actions: ChromeBridgeClient;
  /** Contract popup layer slot (`root`, `hold()`, `show()`). */
  readonly popups: PopupLayerSlot | null;
  /** Optional 4-slot `E-chrome-split` (`view-pool`) pool for pane-bounded Chrome overlays. */
  readonly chromePool?: ChromePopupPool | null;
  /**
   * Called with the DOM element representing the page area inside `host` (or `null` on unmount).
   * `screen/slots/**` observes this element and forwards its viewport-relative bounds via `pages.setBounds`.
   */
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  /** Optional remote frame stream source for view-only / remote-control modes. */
  readonly remoteFrames?: RemoteFrameSource | null;
  /** Optional shared window-level presence surface layer (never disposed by browser chrome). */
  readonly presenceLayer?: BrowserPresenceSurfaceLayer | null;
  /** Optional observer hook for popover state changes (useful in tests and preview). */
  readonly onPopoverChange?: (popover: ChromePopoverRequest | null) => void;
  /** Subscribe to detached browser window shortcut commands (`focus-address`, `find-in-page`, `new-tab`, etc.). */
  readonly subscribeCommand?: (listener: (command: ChromeWindowCommand) => void) => () => void;
}

export interface BrowserChromeHandle {
  readonly unmount: () => void;
}
