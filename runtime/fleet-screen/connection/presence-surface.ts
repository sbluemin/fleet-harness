import {
  isPresenceSurface,
  parsePresenceTarget,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import type { PresenceActivityInput, PresenceClient, PresenceDeviceView } from "./presence-client.js";
import {
  createPresencePointerController,
  type PresenceAnchorRegistration,
  type PresencePointerController,
  type PresencePointerStats,
} from "./presence-pointer.js";

type Mode = Exclude<PresenceActivityInput["mode"], "idle">;
type Anchor = Omit<PresenceAnchorRegistration, "surface" | "target">;

interface Target {
  readonly surface: PresenceSurface;
  readonly target: string;
  readonly element: Element;
}

interface Panel {
  registerAnchor(anchor: Anchor): () => void;
  /** Only for actual input or actions. Never pass field contents. */
  activate(mode?: Mode): void;
  /** A delayed update must not claim activity from a different panel. */
  setMode(mode: Mode): void;
  dispose(): void;
}

interface Layer {
  registerTarget(view: Target): Panel;
  getStats(): PresencePointerStats;
}

interface ActivePanel extends Target {
  readonly pointer: PresencePointerController;
  readonly doc: Document;
  readonly bindAnchors: () => void;
  readonly unbindAnchors: () => void;
}

const emptyStats: PresencePointerStats = {
  registeredAnchors: 0, activeCursors: 0, activeRipples: 0,
  hasScheduledFrame: false, hasScrollResizeListeners: false, outgoingListeners: 0,
};

/**
 * One connection has one v1 activity slot, even when several documents share it.
 * Keep only live registrations strongly referenced. A cached layer can be reused
 * after its last panel has released the DOM controller and subscriptions.
 */
export function createPresenceSurfaces(
  client: PresenceClient,
  deviceLabel: (device: PresenceDeviceView, doc: Document) => string,
) {
  const layers = new WeakMap<Document, Layer>();
  const panels = new Set<Panel>();
  let active: ActivePanel | null = null;
  let blurred = false;
  let supported = client.isSupported();
  let peers = new Set<string>();
  let unsubscribe: Array<() => void> = [];
  let disposed = false;

  function syncAudience() {
    if (!active) return;
    const { target, pointer } = active;
    const enabled = supported && client.isSender() && !active.doc.hidden && client.getAudienceTargets().has(target);
    if (!supported || !client.isSender() || active.doc.hidden) pointer.cancelPanelExits();
    pointer.setLocalTarget(enabled ? target : null);
    pointer.setAudienceTargets(enabled && !blurred ? [target] : []);
  }

  function report(mode: Mode) {
    if (!active || blurred || !supported || !client.isSender() || active.doc.hidden) return;
    client.setActivity({ surface: active.surface, target: active.target, mode });
  }

  function syncPeers() {
    const snapshot = client.getSnapshot();
    const reconnected = !supported && snapshot.supported;
    supported = snapshot.supported;
    if (!active) return;
    active.pointer.cancelPanelExits((anchor, id) => !snapshot.devices.some(device =>
      device.id === id && device.state === "online" && device.activity?.target === anchor.target));
    const next = new Set<string>();
    for (const device of snapshot.devices) {
      if (!device.isSelf && device.state === "online" && device.activity?.target === active.target) next.add(device.id);
    }
    for (const id of peers) if (!next.has(id)) active.pointer.removeDevice(id);
    peers = next;
    syncAudience();
    if (reconnected) report("viewing");
  }

  function subscribe() {
    supported = client.isSupported();
    unsubscribe = [
      client.subscribe(syncPeers),
      client.subscribeAudience(syncAudience),
      client.subscribeSender(() => {
        syncAudience();
        report("viewing");
      }),
      client.subscribeCursor(payload => {
        if (peers.has(payload.deviceId)) active?.pointer.applyCursor(payload);
      }),
      client.subscribeClick(payload => {
        if (peers.has(payload.deviceId)) active?.pointer.applyClick(payload);
      }),
    ];
  }

  function select(next: ActivePanel | null, mode: Mode = "viewing") {
    const previous = active;
    if (previous === next && !blurred) {
      report(mode);
      return;
    }
    if (previous !== next) {
      previous?.pointer.cancelPanelExits();
      if (previous && next && previous.doc === next.doc && previous.target !== next.target
        && previous.element.isConnected && !previous.doc.hidden) {
        previous.pointer.beginPanelExit();
      }
      previous?.unbindAnchors();
      previous?.pointer.setLocalTarget(null);
      previous?.pointer.setAudienceTargets([]);
      peers.clear();
      active = next;
      next?.bindAnchors();
    }
    blurred = false;
    if (next) {
      syncPeers();
      report(mode);
    } else if (previous && supported && client.isSender() && !disposed) {
      client.setActivity({ surface: previous.surface, target: null, mode: "idle" });
    }
  }

  function createLayer(doc: Document): Layer {
    let pointer: PresencePointerController | undefined;
    const roots = new Map<Element, ActivePanel>();
    const history = new Set<ActivePanel>();

    function onBlur() {
      if (active?.doc !== doc || blurred) return;
      // Keep receiving in a visible background window. Only another interaction
      // may reclaim send ownership, never focus, deferred editing or a close.
      blurred = true;
      client.suspendActivity();
      syncAudience();
    }

    function onVisibility() {
      if (doc.hidden && active?.doc === doc) select(null);
    }

    function nearestRoot(element: Element | null): ActivePanel | undefined {
      for (let el = element; el; el = el.parentElement) {
        const root = roots.get(el);
        if (root) return root;
      }
    }

    function registerTarget({ surface, target, element }: Target): Panel {
      if (disposed || element.ownerDocument !== doc || !isPresenceSurface(surface) || !parsePresenceTarget(target)) {
        throw new Error("Invalid presence target or document");
      }
      if (roots.has(element)) throw new Error("Presence root is already registered");
      if (!pointer) {
        pointer = createPresencePointerController({
          window: doc.defaultView ?? undefined,
          document: doc,
          getDeviceLabel(id) {
            const device = client.getSnapshot().devices.find(row => row.id === id);
            return device ? deviceLabel(device, doc) : null;
          },
          onEmitCursor: sample => client.sendCursor(sample),
          onEmitClick: sample => client.sendClick(sample),
        });
        doc.addEventListener("visibilitychange", onVisibility);
        doc.defaultView?.addEventListener("blur", onBlur);
      }

      // Only the selected registration binds its anchors, even if the same
      // target has already reopened before an old panel finishes unmounting.
      const anchors = new Map<PresenceAnchorRegistration, (() => void) | undefined>();
      const entry: ActivePanel = {
        surface, target, element, pointer, doc,
        bindAnchors() {
          for (const anchor of anchors.keys()) anchors.set(anchor, entry.pointer.registerAnchor(anchor));
        },
        unbindAnchors() {
          for (const [anchor, off] of anchors) {
            off?.();
            anchors.set(anchor, undefined);
          }
        },
      };
      roots.set(element, entry);
      const events = ["pointerdown", "keydown", "click"];
      function onInteraction(event: Event) {
        if (!event.isTrusted || (active === entry && !blurred)) return;
        if (nearestRoot(event.target as Element) === entry) panel.activate();
      }

      const panel: Panel = {
        registerAnchor(anchor) {
          if (!panels.has(panel) || anchor.element.ownerDocument !== doc) return () => {};
          const registration: PresenceAnchorRegistration = {
            ...anchor, surface, target,
            matchesHitElement(hit, el) {
              return nearestRoot(hit) === entry && (anchor.matchesHitElement?.(hit, el) ?? el.contains(hit));
            },
          };
          anchors.set(registration, active === entry ? entry.pointer.registerAnchor(registration) : undefined);
          return () => {
            const off = anchors.get(registration);
            if (!anchors.delete(registration)) return;
            if (off) off();
            else entry.pointer.cancelPanelExits(anchor => anchor === registration);
          };
        },
        activate(mode = "viewing") {
          if (!panels.has(panel) || doc.hidden || !element.isConnected) return;
          history.delete(entry);
          history.add(entry);
          select(entry, mode);
        },
        setMode(mode) {
          if (active === entry) report(mode);
        },
        dispose() {
          if (!panels.delete(panel)) return;
          for (const event of events) element.removeEventListener(event, onInteraction, true);
          roots.delete(element);
          history.delete(entry);
          if (active === entry) {
            const fallback = !disposed && !blurred && !doc.hidden
              ? [...history].findLast(item => item.element.isConnected)
              : null;
            select(fallback ?? null);
          }
          entry.pointer.cancelPanelExits(anchor => anchors.has(anchor));
          anchors.clear();
          if (roots.size === 0) {
            doc.removeEventListener("visibilitychange", onVisibility);
            doc.defaultView?.removeEventListener("blur", onBlur);
            pointer?.destroy();
            pointer = undefined;
          }
          if (panels.size === 0) {
            for (const stop of unsubscribe) stop();
            unsubscribe = [];
          }
        },
      };
      if (panels.size === 0) subscribe();
      panels.add(panel);
      for (const event of events) element.addEventListener(event, onInteraction, true);
      return panel;
    }

    return { registerTarget, getStats: () => pointer?.getStats() ?? emptyStats };
  }

  return {
    get(doc: Document): Layer {
      let layer = layers.get(doc);
      if (!layer) {
        layer = createLayer(doc);
        layers.set(doc, layer);
      }
      return layer;
    },
    dispose() {
      disposed = true;
      for (const panel of panels) panel.dispose();
    },
  };
}
