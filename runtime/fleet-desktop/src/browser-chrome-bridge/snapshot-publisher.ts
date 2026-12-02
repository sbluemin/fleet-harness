import {
  CHROME_BRIDGE_TOPICS,
  type ChromeBridgeTopic,
  type ChromeSnapshot,
  type ChromeSurfaceRef,
} from "../../bridge/chrome.js";
import { sameSurfaceRef, surfaceRefKey } from "./surface-resolver.js";

/**
 * Authorized frame destination receiving `chrome.snapshot` push events on `fleet-desktop:event`.
 *
 * - `screen`: receives snapshots for surfaces owned by `windowId`.
 * - `detached-window`: receives snapshots ONLY for its single bound `surface`.
 */
export type ChromeSnapshotTarget =
  | {
      readonly kind: "screen";
      readonly windowId: string;
      readonly send: (topic: ChromeBridgeTopic, snapshot: ChromeSnapshot) => void;
    }
  | {
      readonly kind: "detached-window";
      readonly windowId: string;
      readonly surface: ChromeSurfaceRef;
      readonly send: (topic: ChromeBridgeTopic, snapshot: ChromeSnapshot) => void;
    };

export interface ChromeSnapshotPublisher {
  /** Register a screen or detached window target and immediately hydrate it with latest matching snapshots. */
  registerTarget(target: ChromeSnapshotTarget): () => void;
  /** Publish a projected snapshot to authorized targets, deduplicating unchanged payloads. */
  publish(windowId: string, snapshot: ChromeSnapshot): void;
  /** Read the most recently published snapshot for a surface (or null). */
  getLatest(surface: ChromeSurfaceRef): ChromeSnapshot | null;
  /** Forget cached snapshot & dedup state when a surface is disposed. */
  removeSurface(surface: ChromeSurfaceRef): void;
  /** Remove all targets and dedup state associated with a closed window. */
  clearWindow(windowId: string): void;
  dispose(): void;
}

interface StoredSurfaceSnapshot {
  readonly windowId: string;
  readonly snapshot: ChromeSnapshot;
  readonly serialized: string;
}

function targetMayReceive(target: ChromeSnapshotTarget, surfaceWindowId: string, surface: ChromeSurfaceRef): boolean {
  if (target.kind === "detached-window") {
    return target.windowId === surfaceWindowId && sameSurfaceRef(target.surface, surface);
  }
  return target.windowId === surfaceWindowId;
}

/**
 * Pushes projected `ChromeSnapshot` payloads on topic `chrome.snapshot` whenever state changes,
 * enforcing per-window / per-detached-surface isolation and per-target JSON deduplication.
 */
export function createChromeSnapshotPublisher(): ChromeSnapshotPublisher {
  const targets = new Map<ChromeSnapshotTarget, Map<string, string>>();
  const latest = new Map<string, StoredSurfaceSnapshot>();

  const deliverToTarget = (
    target: ChromeSnapshotTarget,
    lastSentByKey: Map<string, string>,
    key: string,
    stored: StoredSurfaceSnapshot,
  ): void => {
    if (!targetMayReceive(target, stored.windowId, stored.snapshot.surface)) return;
    if (lastSentByKey.get(key) === stored.serialized) return;
    lastSentByKey.set(key, stored.serialized);
    target.send(CHROME_BRIDGE_TOPICS.snapshot, stored.snapshot);
  };

  return {
    registerTarget(target) {
      const sentMap = new Map<string, string>();
      targets.set(target, sentMap);
      for (const [key, stored] of latest) {
        deliverToTarget(target, sentMap, key, stored);
      }
      return () => {
        targets.delete(target);
      };
    },

    publish(windowId, snapshot) {
      const key = surfaceRefKey(snapshot.surface);
      const serialized = JSON.stringify(snapshot);
      const stored: StoredSurfaceSnapshot = { windowId, snapshot, serialized };
      latest.set(key, stored);
      for (const [target, sentMap] of [...targets]) {
        deliverToTarget(target, sentMap, key, stored);
      }
    },

    getLatest(surface) {
      return latest.get(surfaceRefKey(surface))?.snapshot ?? null;
    },

    removeSurface(surface) {
      const key = surfaceRefKey(surface);
      latest.delete(key);
      for (const sentMap of targets.values()) {
        sentMap.delete(key);
      }
    },

    clearWindow(windowId) {
      for (const target of [...targets.keys()]) {
        if (target.windowId === windowId) targets.delete(target);
      }
    },

    dispose() {
      targets.clear();
      latest.clear();
    },
  };
}
