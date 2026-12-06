import type { RemotePreviewTarget } from "@fleet-console/protocol/features/computer-use/shared/remote-preview";

import type {
  RemoteStreamChannelAdapter,
  RemoteStreamHub,
} from "../../../foundation/remote-stream/index.js";
import { REMOTE_PREVIEW_MAX_SESSIONS } from "./remote-preview.js";

export interface ComputerUseRemoteStreamAdapterDeps {
  readonly hub: RemoteStreamHub;
  readonly maxSessions?: number;
  readonly onViewersChanged?: (count: number) => void;
}

export interface ComputerUseRemoteStreamAdapter {
  readonly adapter: RemoteStreamChannelAdapter;
  /**
   * Synchronize active owned targets (objective and commodore chat multi-window slots)
   * and host `sending` state. Ends removed targets independently and terminates all
   * targets immediately when `sending` turns off or Computer Use stops.
   */
  sync(targets: readonly RemotePreviewTarget[], sending: boolean): void;
  viewers(): number;
  dispose(): void;
}

/**
 * Computer Use host adapter for the shared `RemoteStreamHub`.
 *
 * Enforces the Computer Use remote preview boundaries:
 * - Viewers: remote listener only (loopback rejected), `full` session only (`monitoring` rejected),
 *   never `objective-browser`, bounded by `maxSessions` distinct sessions.
 * - Publishers: loopback managed Desktop proof only, while `sending === true` and `targetId` is live.
 * - Ownership & isolation: tracks multi-window `objective` and `commodore` chat targets independently;
 *   disabling `sending` or dropping a target immediately purges cached frames and ends subscribers.
 */
export function createComputerUseRemoteStreamAdapter(
  deps: ComputerUseRemoteStreamAdapterDeps,
): ComputerUseRemoteStreamAdapter {
  const { hub } = deps;
  const maxSessions = deps.maxSessions ?? REMOTE_PREVIEW_MAX_SESSIONS;
  let activeTargets = new Map<string, RemotePreviewTarget>();
  let sending = false;
  let viewerCount = 0;

  const adapter: RemoteStreamChannelAdapter = {
    channel: "computer-use",
    authorizeViewer(viewer, targetId, options) {
      if (!viewer.isLive()) {
        return { ok: false, code: "unauthorized" };
      }
      if (viewer.audience !== "remote") {
        return { ok: false, code: "unauthorized", detail: "remote_only" };
      }
      if (viewer.access !== "full") {
        return { ok: false, code: "unauthorized", detail: "preview_full_only" };
      }
      if (viewer.client === "objective-browser" || viewer.sessionHandle === null) {
        return { ok: false, code: "unauthorized" };
      }
      if (!sending) {
        return { ok: false, code: "target_unavailable", detail: "sending_disabled" };
      }
      if (!activeTargets.has(targetId)) {
        return { ok: false, code: "target_unavailable", detail: "target_not_found" };
      }
      const alreadyActive = options?.existingSessionActive === true;
      const activeCount = options?.activeSessionCount ?? 0;
      if (!alreadyActive && activeCount >= maxSessions) {
        return { ok: false, code: "busy", detail: "preview_busy" };
      }
      return { ok: true, publisherTargetId: targetId };
    },
    authorizePublisher(publisher, targetId) {
      if (!publisher.authorizedChannels.has("computer-use")) {
        return { ok: false, code: "unauthorized" };
      }
      if (!sending) {
        return { ok: false, code: "target_unavailable", detail: "not_sending" };
      }
      if (!activeTargets.has(targetId)) {
        return { ok: false, code: "target_unavailable", detail: "stale_target" };
      }
      return { ok: true, viewerTargetId: targetId };
    },
    onChannelViewersChanged(count) {
      if (count === viewerCount) return;
      viewerCount = count;
      deps.onViewersChanged?.(count);
    },
  };

  function sync(targets: readonly RemotePreviewTarget[], nextSending: boolean): void {
    const next = new Map<string, RemotePreviewTarget>();
    for (const item of targets) {
      if (!next.has(item.id)) next.set(item.id, item);
    }
    activeTargets = next;
    sending = nextSending;

    if (!sending) {
      hub.endChannel("computer-use", "sending-disabled");
      return;
    }
    if (activeTargets.size === 0) {
      hub.endChannel("computer-use", "target-closed");
      return;
    }
    hub.reconcileChannelTargets("computer-use", new Set(activeTargets.keys()), "target-closed");
  }

  return {
    adapter,
    sync,
    viewers: () => viewerCount,
    dispose() {
      activeTargets.clear();
      sending = false;
      hub.endChannel("computer-use", "target-closed");
    },
  };
}
