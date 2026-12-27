import {
  type BridgePagePresentation,
  type BridgePageViewport,
  type DesktopBridgeClient,
} from "../bridge-client.js";
import type { PageSlot, PageSurface, SlotValue } from "./contract.js";
import { createSlotValue, type MutableSlotValue } from "./slot-value.js";

function surfaceKey(surface: PageSurface): string {
  return `${surface.connectionId}\0${surface.surfaceId}`;
}

function viewportEqual(a: BridgePageViewport | null, b: BridgePageViewport | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.width === b.width && a.height === b.height;
}

export function createPageSlot(
  bridge: DesktopBridgeClient,
): { readonly slot: PageSlot; readonly dispose: () => void } {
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

  const attachmentListeners = new Set<Parameters<PageSlot["onAttachment"]>[0]>();
  const unsubAttachment = bridge.on.attachment((ev) => {
    const bytesCopy = new Uint8Array(ev.pngBytes.byteLength);
    bytesCopy.set(ev.pngBytes);
    const image = new Blob([bytesCopy], { type: "image/png" });
    const payload = {
      surface: { connectionId: ev.connectionId, surfaceId: ev.surfaceId },
      kind: ev.kind,
      image,
      ...(ev.source ? { source: ev.source } : {}),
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

  const slot: PageSlot = {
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
    openWindow(surface) {
      void bridge.pages.openWindow({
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
      attachmentListeners.clear();
      unsubViewport();
      unsubPresentation();
      unsubAttachment();
    },
  };
}
