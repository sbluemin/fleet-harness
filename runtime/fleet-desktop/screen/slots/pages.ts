import type {
  BridgePageBounds,
  BridgePagePresentation,
  BridgePageViewport,
  DesktopBridgeClient,
} from "../bridge-client.js";
import type { PageSlot, PageSurface, SlotValue } from "./contract.js";
import { createSlotValue, type MutableSlotValue } from "./slot-value.js";

/**
 * Mount handle returned by Fleet Browser chrome (`screen/chrome/`, owned by browser-chrome dev).
 * `pageArea` is the element whose viewport-relative rectangle `PageSlot` observes and relays
 * to main via `pages.setBounds` — the sole coordinate channel between screen and Desktop main.
 */
export interface MountedBrowserChrome {
  readonly pageArea: HTMLElement;
  unmount(): void;
}

export interface BrowserChromeMountDeps {
  readonly surface: PageSurface;
  readonly bridge: DesktopBridgeClient;
}

export type MountBrowserChrome = (host: HTMLElement, deps: BrowserChromeMountDeps) => MountedBrowserChrome;

export interface PageSlotOptions {
  readonly mountBrowserChrome?: MountBrowserChrome;
  readonly requestAnimationFrame?: typeof globalThis.requestAnimationFrame;
  readonly cancelAnimationFrame?: typeof globalThis.cancelAnimationFrame;
}

function surfaceKey(surface: PageSurface): string {
  return `${surface.connectionId}\0${surface.surfaceId}`;
}

function viewportEqual(a: BridgePageViewport | null, b: BridgePageViewport | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.width === b.width && a.height === b.height;
}

function boundsEqual(a: BridgePageBounds | null, b: BridgePageBounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function measureElementBounds(element: HTMLElement): BridgePageBounds {
  const rect = element.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

/**
 * Fallback placeholder rendered inside `host` before `screen/chrome/`'s real
 * `mountBrowserChrome` is merged into `arch/desktop`.
 */
function mountPlaceholderChrome(host: HTMLElement, deps: BrowserChromeMountDeps): MountedBrowserChrome {
  const doc = host.ownerDocument;
  const wrapper = doc.createElement("div");
  wrapper.className = "fleet-page-placeholder";
  wrapper.setAttribute("data-fleet-page-placeholder", "true");
  wrapper.setAttribute("data-connection-id", deps.surface.connectionId);
  wrapper.setAttribute("data-surface-id", deps.surface.surfaceId);

  const bar = doc.createElement("div");
  bar.className = "fleet-page-placeholder-bar";
  bar.textContent = `Browser surface (${deps.surface.connectionId} / ${deps.surface.surfaceId})`;

  const pageArea = doc.createElement("div");
  pageArea.className = "fleet-page-placeholder-area";
  pageArea.setAttribute("data-fleet-page-area", "true");

  wrapper.appendChild(bar);
  wrapper.appendChild(pageArea);
  host.appendChild(wrapper);

  return {
    pageArea,
    unmount() {
      wrapper.remove();
    },
  };
}

interface ActiveAttachment {
  readonly key: string;
  readonly surface: PageSurface;
  readonly host: HTMLElement;
  readonly teardown: () => void;
}

export function createPageSlot(
  bridge: DesktopBridgeClient,
  options: PageSlotOptions = {},
): { readonly slot: PageSlot; readonly dispose: () => void } {
  const mountChrome = options.mountBrowserChrome ?? mountPlaceholderChrome;
  const raf = options.requestAnimationFrame
    ?? (typeof globalThis.requestAnimationFrame === "function"
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0) as unknown as number);
  const cancelRaf = options.cancelAnimationFrame
    ?? (typeof globalThis.cancelAnimationFrame === "function"
      ? globalThis.cancelAnimationFrame.bind(globalThis)
      : (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>));

  const viewport = createSlotValue<BridgePageViewport | null>(bridge.bootstrap.pages.viewport, viewportEqual);
  const unsubViewport = bridge.on.viewportChanged((next) => viewport.set(next));

  const presentations = new Map<string, MutableSlotValue<BridgePagePresentation>>();
  for (const entry of bridge.bootstrap.pages.presentations) {
    presentations.set(surfaceKey(entry), createSlotValue<BridgePagePresentation>(entry.presentation));
  }
  const getPresentationSlot = (surface: PageSurface): MutableSlotValue<BridgePagePresentation> => {
    const key = surfaceKey(surface);
    let slot = presentations.get(key);
    if (!slot) {
      slot = createSlotValue<BridgePagePresentation>("none");
      presentations.set(key, slot);
    }
    return slot;
  };
  const unsubPresentation = bridge.on.presentationChanged((entry) => {
    getPresentationSlot(entry).set(entry.presentation);
  });

  const hostRequestListeners = new Set<(request: { readonly surface: PageSurface; readonly action: "show" | "hide" }) => void>();
  const unsubHostRequest = bridge.on.hostRequest((ev) => {
    const request = {
      surface: { connectionId: ev.connectionId, surfaceId: ev.surfaceId },
      action: ev.action,
    };
    for (const listener of [...hostRequestListeners]) listener(request);
  });

  const attachmentListeners = new Set<(attachment: { readonly surface: PageSurface; readonly kind: "screenshot" | "annotation"; readonly image: Blob }) => boolean>();
  const unsubAttachment = bridge.on.attachment((ev) => {
    const bytesCopy = new Uint8Array(ev.pngBytes.byteLength);
    bytesCopy.set(ev.pngBytes);
    const image = new Blob([bytesCopy], { type: "image/png" });
    const payload = {
      surface: { connectionId: ev.connectionId, surfaceId: ev.surfaceId },
      kind: ev.kind,
      image,
    };
    let accepted = false;
    for (const listener of [...attachmentListeners]) {
      if (listener(payload) === true) {
        accepted = true;
        break;
      }
    }
    void bridge.pages.attachmentResult({ requestId: ev.requestId, accepted });
  });

  // Contract §6.4 rule 2: one surface per host, one host per surface.
  const bySurface = new Map<string, ActiveAttachment>();
  const byHost = new Map<HTMLElement, ActiveAttachment>();

  const slot: PageSlot = {
    attach(surface, host) {
      const key = surfaceKey(surface);
      bySurface.get(key)?.teardown();
      byHost.get(host)?.teardown();

      const mounted = mountChrome(host, { surface, bridge });
      const { pageArea } = mounted;
      const win = host.ownerDocument.defaultView;

      let detached = false;
      let pendingRafId: number | null = null;
      let lastSentBounds: BridgePageBounds | null = measureElementBounds(pageArea);

      void bridge.pages.attach({
        connectionId: surface.connectionId,
        surfaceId: surface.surfaceId,
        bounds: lastSentBounds,
      });

      const flushBounds = (): void => {
        pendingRafId = null;
        if (detached) return;
        const next = measureElementBounds(pageArea);
        if (boundsEqual(lastSentBounds, next)) return;
        lastSentBounds = next;
        void bridge.pages.setBounds({
          connectionId: surface.connectionId,
          surfaceId: surface.surfaceId,
          bounds: next,
        });
      };

      const scheduleMeasure = (): void => {
        if (detached || pendingRafId !== null) return;
        pendingRafId = raf(flushBounds);
      };

      const resizeObserver = typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => scheduleMeasure())
        : null;
      resizeObserver?.observe(host);
      resizeObserver?.observe(pageArea);

      // Track position shifts caused by sibling layout / ancestor style / scroll / window resize.
      const mutationObserver = typeof MutationObserver !== "undefined" && host.parentElement
        ? new MutationObserver(() => scheduleMeasure())
        : null;
      if (mutationObserver && host.ownerDocument.body) {
        mutationObserver.observe(host.ownerDocument.body, {
          attributes: true,
          attributeFilter: ["style", "class"],
          subtree: true,
          childList: true,
        });
      }

      win?.addEventListener("resize", scheduleMeasure);
      win?.addEventListener("scroll", scheduleMeasure, true);

      const teardown = (): void => {
        if (detached) return;
        detached = true;
        if (pendingRafId !== null) {
          cancelRaf(pendingRafId);
          pendingRafId = null;
        }
        resizeObserver?.disconnect();
        mutationObserver?.disconnect();
        win?.removeEventListener("resize", scheduleMeasure);
        win?.removeEventListener("scroll", scheduleMeasure, true);
        if (bySurface.get(key)?.teardown === teardown) bySurface.delete(key);
        if (byHost.get(host)?.teardown === teardown) byHost.delete(host);
        mounted.unmount();
        void bridge.pages.detach({
          connectionId: surface.connectionId,
          surfaceId: surface.surfaceId,
        });
      };

      const record: ActiveAttachment = { key, surface, host, teardown };
      bySurface.set(key, record);
      byHost.set(host, record);

      return teardown;
    },
    viewport,
    selectSpace(surface, spaceId) {
      void bridge.pages.selectSpace({
        connectionId: surface.connectionId,
        surfaceId: surface.surfaceId,
        spaceId,
      });
    },
    presentation(surface): SlotValue<BridgePagePresentation> {
      return getPresentationSlot(surface);
    },
    focusWindow(surface) {
      void bridge.pages.focusWindow({
        connectionId: surface.connectionId,
        surfaceId: surface.surfaceId,
      });
    },
    onHostRequest(listener) {
      hostRequestListeners.add(listener);
      return () => {
        hostRequestListeners.delete(listener);
      };
    },
    onAttachment(listener) {
      attachmentListeners.add(listener);
      return () => {
        attachmentListeners.delete(listener);
      };
    },
    setForwardedShortcuts(chords) {
      void bridge.pages.setForwardedShortcuts({ chords: [...chords] });
    },
  };

  return {
    slot,
    dispose() {
      for (const active of [...bySurface.values()]) active.teardown();
      bySurface.clear();
      byHost.clear();
      hostRequestListeners.clear();
      attachmentListeners.clear();
      unsubViewport();
      unsubPresentation();
      unsubHostRequest();
      unsubAttachment();
    },
  };
}
