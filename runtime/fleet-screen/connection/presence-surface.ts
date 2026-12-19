import type { PresenceSurface } from "@fleet-console/protocol/foundation/presence/contract";
import type { PresenceActivityInput, PresenceClient } from "./presence-client.js";
import { createPresencePointerController, type PresencePointerControllerOptions } from "./presence-pointer.js";

/**
 * Bind once per participating window and connection. Products explicitly select
 * the active target and register real elements, never the entire document.
 */
export function createPresenceSurface(
  client: PresenceClient,
  doc: Document,
  options: Pick<PresencePointerControllerOptions, "requestAnimationFrame" | "cancelAnimationFrame" | "prefersReducedMotion"> = {},
) {
  const pointer = createPresencePointerController({
    ...options,
    window: doc.defaultView ?? undefined,
    document: doc,
    getDeviceLabel: id => client.getSnapshot().devices.find(device => device.id === id)?.name ?? null,
    onEmitCursor: sample => client.sendCursor(sample),
    onEmitClick: sample => client.sendClick(sample),
  });

  type View = { readonly surface: PresenceSurface; readonly target: string };
  let view: View | null = null;
  let connected = client.isSupported();
  let peers = new Set<string>();
  let disposed = false;

  function syncAudience() {
    const enabled = connected && client.isSender() && !doc.hidden && view !== null;
    const active = enabled && view && client.getAudienceTargets().has(view.target) ? view.target : null;
    pointer.setAudienceTargets(active ? [active] : []);
    pointer.setLocalTarget(active);
  }

  function announce() {
    syncAudience();
    if (view && connected && client.isSender() && !doc.hidden) {
      client.setActivity({ ...view, mode: "viewing" });
    }
  }

  function syncPeers() {
    const { supported, devices } = client.getSnapshot();
    const next = new Set<string>();
    for (const device of devices) {
      if (device.isSelf || device.state !== "online" || !view || device.activity?.target !== view.target) continue;
      next.add(device.id);
    }
    for (const id of peers) if (!next.has(id)) pointer.removeDevice(id);
    peers = next;
    if (connected === supported) return;
    connected = supported;
    if (!connected) pointer.clearAll();
    announce();
  }

  function leave() {
    if (view && connected && client.isSender()) {
      client.setActivity({ surface: view.surface, target: null, mode: "idle" });
    }
    pointer.setLocalTarget(null);
    pointer.setAudienceTargets([]);
    pointer.clearAll();
  }

  function onVisibility() {
    if (doc.hidden) leave();
    else announce();
  }

  const unsubscribe = [
    client.subscribe(syncPeers),
    client.subscribeAudience(syncAudience),
    client.subscribeSender(announce),
    client.subscribeCursor(payload => {
      if (peers.has(payload.deviceId)) pointer.applyCursor(payload);
    }),
    client.subscribeClick(payload => {
      if (peers.has(payload.deviceId)) pointer.applyClick(payload);
    }),
  ];
  doc.addEventListener("visibilitychange", onVisibility);

  return {
    registerAnchor: pointer.registerAnchor,
    getStats: pointer.getStats,
    /** Use null on route changes or when switching to a different server. */
    setView(next: View | null) {
      if (disposed) return;
      if (!next) leave();
      view = next;
      syncPeers();
      announce();
    },
    /** Report an actual edit or action, never the field value or input event. */
    setMode(mode: Exclude<PresenceActivityInput["mode"], "idle">) {
      if (disposed || !view || doc.hidden) return;
      client.setActivity({ ...view, mode });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      leave();
      doc.removeEventListener("visibilitychange", onVisibility);
      for (const stop of unsubscribe) stop();
      pointer.destroy();
    },
  };
}
