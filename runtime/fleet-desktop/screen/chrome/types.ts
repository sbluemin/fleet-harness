/**
 * Integration seam between `screen/slots/**` (screen-dev) and `screen/chrome/**` (chrome-dev).
 *
 * `mountBrowserChrome(host, deps)` never imports a concrete Electron bridge directly — all state,
 * actions, popup layer access, remote frame streaming, and page-area element callbacks are injected.
 */

import type { ChromeBridgeClient, ChromeCssRect, ChromeSnapshot } from "../../bridge/chrome.js";
import type { RemoteFrameMeta, RemoteFramePacket, RemoteFrameSource } from "./remote-input.js";

export type { RemoteFrameMeta, RemoteFramePacket, RemoteFrameSource };

/** Popup-layer hook reserved for Mission #22 (menus, dialogs, guard, rail flyout, toast). */
export interface BrowserChromePopupHost {
  readonly getRoot: () => HTMLElement | null;
  readonly subscribeRoot: (listener: () => void) => () => void;
  /** Full-layer modal hold (Contract 6.3). */
  readonly hold: () => () => void;
  /**
   * Optional sub-region hit-test registration for non-modal overlays (lane design §6.1 item 1):
   * regions inside take input on the popup layer while clicks outside pass through below.
   */
  readonly setInputRegions?: (id: string, regions: readonly ChromeCssRect[]) => void;
}

/** Popover triggers owned by the skeleton chrome; rendered on the popup layer in Mission #22. */
export type ChromePopoverRequest =
  | { readonly kind: "menu" }
  | { readonly kind: "spaces" }
  | { readonly kind: "suggestions"; readonly query: string }
  | { readonly kind: "tabs-menu"; readonly x: number; readonly y: number }
  | { readonly kind: "rail-flyout" };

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
  /** Popup layer seam (placeholder in Mission #12; consumed by overlays in Mission #22). */
  readonly popups: BrowserChromePopupHost | null;
  /**
   * Called with the DOM element representing the page area inside `host` (or `null` on unmount).
   * `screen/slots/**` observes this element and forwards its viewport-relative bounds via `pages.setBounds`.
   */
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  /** Optional remote frame stream source for view-only / remote-control modes. */
  readonly remoteFrames?: RemoteFrameSource | null;
  /** Optional observer hook for skeleton popover triggers (useful in tests, preview, and Mission #22 wiring). */
  readonly onPopoverChange?: (popover: ChromePopoverRequest | null) => void;
}

export interface BrowserChromeHandle {
  readonly unmount: () => void;
}
