import { formatPresenceAnchor, formatPresenceTarget, type PresenceTargetRef } from "@fleet-console/protocol/foundation/presence/contract";
import { createPresenceSurface } from "@fleet-console/screen/connection";
import { getServerStorePresence } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

type FlowTarget = Extract<PresenceTargetRef, { kind: "board" | "review-queue" | "objective" }>;
type Panel = { surface: "flow"; target: string; element: HTMLElement };

// Temporary adapter for the single-view API. Only this adapter owns the
// underlying layer until server-presence provides the window-wide registry.
const windows = new WeakMap<Document, WeakMap<ServerStore, ReturnType<typeof createFlowLayer>>>();

function createFlowLayer(server: ServerStore, doc: Document, onEmpty: () => void) {
  const layer = createPresenceSurface(getServerStorePresence(server), doc);
  const recent: Panel[] = [];
  let mounted = 0;
  return {
    registerTarget(panel: Panel) {
      mounted++;
      const { surface, target, element } = panel;
      const activate = (mode?: "editing") => {
        if (recent.at(-1) !== panel) {
          const index = recent.indexOf(panel);
          if (index >= 0) recent.splice(index, 1);
          recent.push(panel);
          layer.setView({ surface, target });
        }
        if (mode) layer.setMode(mode);
      };
      const onInteraction = (event: Event) => {
        if (event.isTrusted) activate();
      };
      const interactions = ["pointerdown", "keydown", "click"] as const;
      for (const name of interactions) element.addEventListener(name, onInteraction, true);
      return {
        activate,
        setMode(mode: "viewing") {
          if (recent.at(-1) === panel) layer.setMode(mode);
        },
        registerAnchor(anchor: { anchor: string; element: HTMLElement }) {
          return layer.registerAnchor({ surface, target, ...anchor });
        },
        dispose() {
          for (const name of interactions) element.removeEventListener(name, onInteraction, true);
          const wasActive = recent.at(-1) === panel;
          const index = recent.indexOf(panel);
          if (index >= 0) recent.splice(index, 1);
          if (--mounted === 0) {
            onEmpty();
            layer.dispose();
          } else if (wasActive) {
            const previous = recent.at(-1);
            layer.setView(previous ? { surface, target: previous.target } : null);
          }
        },
      };
    },
  };
}

function getFlowLayer(server: ServerStore, doc: Document) {
  let stores = windows.get(doc);
  if (!stores) {
    stores = new WeakMap();
    windows.set(doc, stores);
  }
  let layer = stores.get(server);
  if (!layer) {
    layer = createFlowLayer(server, doc, () => stores.delete(server));
    stores.set(server, layer);
  }
  return layer;
}

export function createFlowPresence(server: ServerStore | null, ref: FlowTarget) {
  const target = formatPresenceTarget(ref);
  if (!server || !target) return null;

  // React attaches child refs before the parent. Cards and sections can
  // then mount independently as the user expands or collapses them.
  const entries = new Map<HTMLElement, { anchor: string; release?: () => void }>();
  let panel: ReturnType<ReturnType<typeof getFlowLayer>["registerTarget"]> | undefined;
  return {
    mount(root: HTMLElement | null) {
      if (!root) return;
      const layer = getFlowLayer(server, root.ownerDocument);
      panel = layer.registerTarget({ surface: "flow", target, element: root });
      for (const [element, entry] of entries) entry.release = panel.registerAnchor({ element, anchor: entry.anchor });
      const onEdit = (event: Event) => {
        if (!event.isTrusted || !(event.target instanceof HTMLElement)) return;
        if (!event.target.matches("textarea, input[type=text], input:not([type])") && !event.target.isContentEditable) return;
        if (event.type === "input") panel?.activate("editing");
        else panel?.setMode("viewing");
      };
      root.addEventListener("input", onEdit, true);
      root.addEventListener("focusout", onEdit, true);
      return () => {
        root.removeEventListener("input", onEdit, true);
        root.removeEventListener("focusout", onEdit, true);
        for (const entry of entries.values()) entry.release?.();
        panel?.dispose();
        panel = undefined;
      };
    },
    anchor: ref.kind === "review-queue" ? undefined : (element: HTMLElement | null) => {
      if (!element) return;
      const anchor = formatPresenceAnchor(ref.kind === "board"
        ? { kind: "card", cardId: element.dataset.commandBoardCard! }
        : { kind: "section", sectionId: element.dataset.sheetSection! });
      if (!anchor) return;
      const entry = { anchor, release: panel?.registerAnchor({ element, anchor }) };
      entries.set(element, entry);
      return () => {
        entry.release?.();
        entries.delete(element);
      };
    },
  };
}
