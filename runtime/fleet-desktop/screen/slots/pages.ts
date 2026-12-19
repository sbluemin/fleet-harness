import { getActiveServer, getServerStorePresenceSurface } from "@fleet-console/screen";

import type { ChromeBridgeClient, ChromeLang, ChromeSnapshot } from "../../bridge/chrome.js";
import {
  mountBrowserChrome as defaultMountBrowserChrome,
  type BrowserChromeHandle,
  type BrowserPresenceSurfaceLayer,
  type MountBrowserChromeDeps,
  type RemoteFrameSource,
} from "../chrome/index.js";
import {
  createAppSchemeRemoteFrameSource,
  resolveChromeRemoteStreamControl,
} from "../chrome/remote-frame-source.js";
import {
  type BridgePageBounds,
  type BridgePagePresentation,
  type BridgePageViewport,
  type DesktopBridgeClient,
} from "../bridge-client.js";
import type { PageSlot, PageSurface, PopupLayerSlot, SlotValue } from "./contract.js";
import type { ChromePopupPool } from "./popups.js";
import { createSlotValue, type MutableSlotValue } from "./slot-value.js";

export type MountBrowserChromeFn = (host: HTMLElement, deps: MountBrowserChromeDeps) => BrowserChromeHandle;

export interface PageSlotOptions {
  /** Shared popup layer slot, handed to the chrome as it is. */
  readonly popups?: PopupLayerSlot | null;
  /** Optional 4-slot `view-pool` Chrome popup pool (pane-bounded `primary` + `guard`/`toast`/`rail`). */
  readonly chromePool?: ChromePopupPool | null;
  /** Override `mountBrowserChrome` (defaults to `screen/chrome/index.ts`'s React chrome). */
  readonly mountBrowserChrome?: MountBrowserChromeFn;
  /** Optional remote frame source factory per surface (for remote view-only / control modes). */
  readonly getRemoteFrames?: (surface: PageSurface) => RemoteFrameSource | null;
  /** Optional shared window-level presence surface resolver (defaults to `getServerStorePresenceSurface`). */
  readonly getPresenceLayer?: (surface: PageSurface, doc: Document) => BrowserPresenceSurfaceLayer | null;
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
    x: Math.max(0, Math.round(rect.left)),
    y: Math.max(0, Math.round(rect.top)),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
  };
}

function resolveChromeLang(locale: string): ChromeLang {
  return locale.toLowerCase().startsWith("ko") ? "ko" : "en";
}

function createInitialChromeSnapshot(surface: PageSurface, bridge: DesktopBridgeClient): ChromeSnapshot {
  return {
    surface: { connectionId: surface.connectionId, surfaceId: surface.surfaceId },
    lang: resolveChromeLang(bridge.bootstrap.locale),
    platform: bridge.bootstrap.platform,
    mode: "pane",
    chrome: null,
    spaceId: "default",
    pinned: false,
    orientation: "horizontal",
    autoExpand: false,
    leading: 0,
    trailing: 0,
    zoom: 1,
    busy: false,
    notice: null,
    info: null,
    suggest: null,
    captureAvailable: false,
    importUnavailable: false,
    draft: null,
    control: null,
    passwordPrompt: null,
    passwordPicker: null,
    viewOnly: null,
  };
}

interface ActiveAttachment {
  readonly key: string;
  readonly surface: PageSurface;
  readonly host: HTMLElement;
  readonly teardown: () => void;
}

/** Contract v0.46 extension adding `closeWindow(surface)` while remaining assignable to `PageSlot`. */
export interface DesktopPageSlot extends PageSlot {
  closeWindow(surface: PageSurface): void;
}

export function createPageSlot(
  bridge: DesktopBridgeClient,
  options: PageSlotOptions = {},
): { readonly slot: DesktopPageSlot; readonly dispose: () => void } {
  const mountChrome: MountBrowserChromeFn = options.mountBrowserChrome ?? defaultMountBrowserChrome;
  const chromeActions: ChromeBridgeClient = bridge.chrome;
  // The chrome takes the contract's `PopupLayerSlot` (`root`, `hold`, `show`) as it is.
  const popupHost: PopupLayerSlot | null = options.popups ?? null;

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

  // Per-surface chrome snapshot store driven by `chrome.snapshot` topic push from main.
  const snapshotsBySurface = new Map<string, MutableSlotValue<ChromeSnapshot>>();
  const getSnapshotSlot = (surface: PageSurface): MutableSlotValue<ChromeSnapshot> => {
    const key = surfaceKey(surface);
    let slot = snapshotsBySurface.get(key);
    if (!slot) {
      slot = createSlotValue<ChromeSnapshot>(createInitialChromeSnapshot(surface, bridge));
      snapshotsBySurface.set(key, slot);
    }
    return slot;
  };
  const unsubChromeSnapshot = bridge.on.chromeSnapshot((snapshot) => {
    getSnapshotSlot(snapshot.surface).set(snapshot);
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

  const slot: DesktopPageSlot = {
    attach(surface, host) {
      const key = surfaceKey(surface);
      bySurface.get(key)?.teardown();
      byHost.get(host)?.teardown();

      const snapshotSlot = getSnapshotSlot(surface);
      const doc = host.ownerDocument;
      const win = doc.defaultView;

      let detached = false;
      let attachedSent = false;
      let currentPageArea: HTMLElement | null = null;
      let pendingRafId: number | null = null;
      let lastSentBounds: BridgePageBounds | null = null;
      let lastSentSliding = false;
      let pendingSlidingBounds: BridgePageBounds | null = null;
      const splitContainer = host.closest<HTMLElement>(".browser-column-split");

      const sendBounds = (next: BridgePageBounds, sliding: boolean): void => {
        if (detached) return;
        if (boundsEqual(lastSentBounds, next) && lastSentSliding === sliding) return;
        lastSentBounds = next;
        lastSentSliding = sliding;
        void bridge.pages.setBounds({
          connectionId: surface.connectionId,
          surfaceId: surface.surfaceId,
          bounds: next,
          ...(sliding ? { sliding: true } : {}),
        }).catch(() => {
          // 예산 거절 등으로 전송이 실패하면 다음 프레임에 최신 경계를 다시 보낸다.
          if (!detached && boundsEqual(lastSentBounds, next) && lastSentSliding === sliding) {
            lastSentBounds = null;
            lastSentSliding = false;
            scheduleBoundsFrame();
          }
        });
      };

      const emitBoundsIfChanged = (target: HTMLElement): void => {
        if (detached) return;
        if (splitContainer?.dataset.preparing === "true") return;
        const sliding = doc.documentElement.dataset.browserPanelMotion === "true";
        pendingSlidingBounds = null;
        sendBounds(measureElementBounds(target), sliding);
      };

      const stopBoundsLoop = (): void => {
        if (pendingRafId !== null) {
          cancelRaf(pendingRafId);
          pendingRafId = null;
        }
      };

      // While an attached surface is visible, read `getBoundingClientRect()` once per animation
      // frame and emit `pages.setBounds` ONLY when rounded CSS-px bounds differ. During a horizontal
      // dock slide (`data-browser-panel-motion="true"`), ResizeObserver captures frame N's layout
      // bounds without sending pre-paint IPC, and the next rAF flushes frame N's bounds right as
      // frame N presents so the native WebContentsView does not lead the DOM chrome by 1 frame.
      const scheduleBoundsFrame = (): void => {
        if (detached || !attachedSent || !currentPageArea || doc.hidden || pendingRafId !== null) return;
        let inRafCall = true;
        let ranSync = false;
        const id = raf(() => {
          ranSync = true;
          pendingRafId = null;
          if (detached || !currentPageArea || doc.hidden) return;
          if (splitContainer?.dataset.preparing === "true") {
            pendingSlidingBounds = null;
          } else if (doc.documentElement.dataset.browserPanelMotion === "true") {
            const queued = pendingSlidingBounds;
            pendingSlidingBounds = null;
            if (queued !== null) {
              sendBounds(queued, true);
            } else if (resizeObserver === null) {
              sendBounds(measureElementBounds(currentPageArea), true);
            }
          } else {
            pendingSlidingBounds = null;
            sendBounds(measureElementBounds(currentPageArea), false);
          }
          if (inRafCall || detached || !currentPageArea || doc.hidden) return;
          scheduleBoundsFrame();
        });
        inRafCall = false;
        if (!ranSync) {
          pendingRafId = id;
        }
      };

      const onVisibilityChange = (): void => {
        if (detached) return;
        if (doc.hidden) {
          stopBoundsLoop();
          return;
        }
        if (attachedSent && currentPageArea) {
          emitBoundsIfChanged(currentPageArea);
          scheduleBoundsFrame();
        }
      };

      const syncImmediately = (): void => {
        if (detached || !attachedSent || !currentPageArea) return;
        emitBoundsIfChanged(currentPageArea);
      };

      const onResizeObserved = (): void => {
        if (detached || !attachedSent || !currentPageArea) return;
        if (splitContainer?.dataset.preparing === "true") return;
        if (doc.documentElement.dataset.browserPanelMotion === "true") {
          pendingSlidingBounds = measureElementBounds(currentPageArea);
          scheduleBoundsFrame();
          return;
        }
        pendingSlidingBounds = null;
        sendBounds(measureElementBounds(currentPageArea), false);
      };

      // Same-frame ResizeObserver preserves a 0px divider-drag gap even if layout updates after
      // our rAF callback; during horizontal dock slide it queues bounds for the next rAF so native
      // view movement aligns with the painted Console frame.
      const resizeObserver = typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => onResizeObserved())
        : null;
      resizeObserver?.observe(host);
      if (splitContainer && splitContainer !== host) {
        resizeObserver?.observe(splitContainer);
      }

      doc.addEventListener("visibilitychange", onVisibilityChange);
      win?.addEventListener("resize", syncImmediately);
      win?.addEventListener("scroll", syncImmediately, true);

      host.dataset.browserChromeReady = "pending";

      const onPageAreaElement = (element: HTMLElement | null): void => {
        if (detached) return;
        if (currentPageArea && currentPageArea !== element) {
          resizeObserver?.unobserve(currentPageArea);
        }
        currentPageArea = element;
        if (element) {
          resizeObserver?.observe(element);
          host.dataset.browserChromeReady = "true";
          if (attachedSent) {
            emitBoundsIfChanged(element);
            scheduleBoundsFrame();
          }
          host.dispatchEvent(new CustomEvent("fleet:browser-chrome-ready", { bubbles: true }));
        } else {
          stopBoundsLoop();
        }
      };

      const remoteStreamControl = resolveChromeRemoteStreamControl(chromeActions);
      const ownedRemoteFrames =
        options.getRemoteFrames === undefined
          ? createAppSchemeRemoteFrameSource({
              surface,
              openRemoteFrames: (input) => chromeActions.openRemoteFrames(input),
              ...(remoteStreamControl ? { remoteStreamControl } : {}),
            })
          : null;
      const syncOwnedRemoteTab = (snapshot: ChromeSnapshot | null): void => {
        if (!ownedRemoteFrames) return;
        const nextTabId =
          snapshot?.viewOnly?.status === "connected" && snapshot.chrome?.activeTabId
            ? snapshot.chrome.activeTabId
            : null;
        ownedRemoteFrames.setActiveTab(nextTabId);
      };
      syncOwnedRemoteTab(snapshotSlot.get());
      const unsubOwnedRemoteFrames = ownedRemoteFrames
        ? snapshotSlot.subscribe(() => syncOwnedRemoteTab(snapshotSlot.get()))
        : null;
      const remoteFrames = options.getRemoteFrames ? options.getRemoteFrames(surface) : ownedRemoteFrames;
      const presenceLayer = options.getPresenceLayer
        ? options.getPresenceLayer(surface, doc)
        : (() => {
            const store = getActiveServer();
            if (!store || store.id !== surface.connectionId) return null;
            return getServerStorePresenceSurface(store, doc);
          })();

      const mounted = mountChrome(host, {
        getSnapshot: () => snapshotSlot.get(),
        subscribe: (listener) => snapshotSlot.subscribe(listener),
        actions: chromeActions,
        popups: popupHost,
        chromePool: options.chromePool ?? null,
        onPageAreaElement,
        waitForDockPaint: true,
        remoteFrames,
        presenceLayer,
      });

      // Attach the surface, but leave the native view parked until chrome reports its page area.
      lastSentBounds = currentPageArea ? measureElementBounds(currentPageArea) : null;
      attachedSent = true;
      void bridge.pages.attach({
        connectionId: surface.connectionId,
        surfaceId: surface.surfaceId,
        bounds: lastSentBounds,
      });
      scheduleBoundsFrame();

      const teardown = (): void => {
        if (detached) return;
        detached = true;
        delete host.dataset.browserChromeReady;
        currentPageArea = null;
        stopBoundsLoop();
        resizeObserver?.disconnect();
        doc.removeEventListener("visibilitychange", onVisibilityChange);
        win?.removeEventListener("resize", syncImmediately);
        win?.removeEventListener("scroll", syncImmediately, true);
        if (bySurface.get(key)?.teardown === teardown) bySurface.delete(key);
        if (byHost.get(host)?.teardown === teardown) byHost.delete(host);
        unsubOwnedRemoteFrames?.();
        mounted.unmount();
        ownedRemoteFrames?.dispose();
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
    closeWindow(surface) {
      void bridge.pages.closeWindow({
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
      unsubChromeSnapshot();
      unsubHostRequest();
      unsubAttachment();
    },
  };
}
