import type { BrowserExecutionHost } from "@fleet-console/protocol/desktop";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";
import type { RemoteStreamQuality } from "@fleet-console/protocol/foundation/remote-stream/contract";

import type {
  RemoteStreamChannelAdapter,
  RemoteStreamHub,
  RemoteStreamTargetDemandSnapshot,
} from "../../../foundation/remote-stream/index.js";
import type { DesktopEngine } from "./desktop-engine.js";
import type { BrowserService } from "./service.js";

export interface BrowserRemoteStreamAdapterDeps {
  readonly hub: RemoteStreamHub;
  readonly desktopEngine: DesktopEngine;
  readonly browserService: BrowserService;
  readonly executionHost: () => BrowserExecutionHost;
}

export interface BrowserRemoteStreamAdapter {
  readonly adapter: RemoteStreamChannelAdapter;
  /** End all browser stream slots immediately (for example on shutdown or host disconnect). */
  endAll(reason?: "target-closed" | "publisher-disconnected"): void;
  dispose(): void;
}

interface ActiveViewWatch {
  release: (lease: boolean) => void;
  unsubscribeClose: () => void;
  quality: RemoteStreamQuality;
  remote: boolean;
}

/**
 * Browser host adapter for the shared `RemoteStreamHub`.
 *
 * Enforces browser view admission (`canViewBrowser` + connected execution host), translates
 * viewer-facing `tabId` <-> publisher-facing `viewId` without ever exposing `viewId` to viewers,
 * syncs `DesktopEngine` watch tickets/quality, and terminates stream slots immediately on view
 * close or engine disconnect.
 */
export function createBrowserRemoteStreamAdapter(
  deps: BrowserRemoteStreamAdapterDeps,
): BrowserRemoteStreamAdapter {
  const { hub, desktopEngine, browserService, executionHost } = deps;
  const watches = new Map<string, ActiveViewWatch>();

  function releaseWatch(viewId: string): void {
    const entry = watches.get(viewId);
    if (!entry) return;
    watches.delete(viewId);
    try { entry.unsubscribeClose(); } catch { /* already closed */ }
    try { entry.release(false); } catch { /* engine already closed */ }
  }

  const adapter: RemoteStreamChannelAdapter = {
    channel: "browser",
    authorizeViewer(viewer, tabId) {
      if (!viewer.isLive() || !viewer.canViewBrowser) {
        return { ok: false, code: "unauthorized" };
      }
      if (executionHost().status !== "connected") {
        return { ok: false, code: "target_unavailable", detail: "browser_unavailable" };
      }
      const viewId = browserService.viewIdOfTab(BROWSER_GLOBAL_ID, tabId);
      if (!viewId) {
        return { ok: false, code: "target_unavailable", detail: "tab_not_found" };
      }
      return { ok: true, publisherTargetId: viewId };
    },
    authorizePublisher(publisher, viewId) {
      if (!publisher.authorizedChannels.has("browser")) {
        return { ok: false, code: "unauthorized", detail: "browser_publisher_manager_only" };
      }
      if (executionHost().status !== "connected") {
        return { ok: false, code: "target_unavailable", detail: "browser_unavailable" };
      }
      const tabId = browserService.tabIdOfView(BROWSER_GLOBAL_ID, viewId);
      if (!tabId || browserService.viewIdOfTab(BROWSER_GLOBAL_ID, tabId) !== viewId) {
        return { ok: false, code: "target_unavailable", detail: "tab_not_found" };
      }
      return { ok: true, viewerTargetId: tabId };
    },
    onTargetDemandChanged(viewId: string, demand: RemoteStreamTargetDemandSnapshot) {
      if (demand.viewerCount <= 0) {
        releaseWatch(viewId);
        return;
      }
      const hasRemote = (demand.remoteViewerCount ?? demand.viewerCount) > 0;
      const existing = watches.get(viewId);
      if (!existing) {
        const release = desktopEngine.acquireWatch(viewId, { quality: demand.quality, remote: hasRemote });
        const unsubscribeClose = desktopEngine.subscribeStream(
          viewId,
          () => undefined,
          () => {
            releaseWatch(viewId);
            hub.endTarget(
              "browser",
              viewId,
              desktopEngine.connected ? "target-closed" : "publisher-disconnected",
            );
          },
        );
        watches.set(viewId, { release, unsubscribeClose, quality: demand.quality, remote: hasRemote });
        return;
      }
      if (existing.quality !== demand.quality || existing.remote !== hasRemote) {
        // Acquire with the new quality/remote flags before releasing the old ticket so watchedViewIds never flickers.
        const nextRelease = desktopEngine.acquireWatch(viewId, { quality: demand.quality, remote: hasRemote });
        const prevRelease = existing.release;
        existing.release = nextRelease;
        existing.quality = demand.quality;
        existing.remote = hasRemote;
        try { prevRelease(false); } catch { /* engine already closed */ }
      }
    },
  };

  return {
    adapter,
    endAll(reason = "publisher-disconnected") {
      for (const viewId of [...watches.keys()]) releaseWatch(viewId);
      hub.endChannel("browser", reason);
    },
    dispose() {
      for (const viewId of [...watches.keys()]) releaseWatch(viewId);
    },
  };
}
