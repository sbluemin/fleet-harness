import { formatPresenceAnchor, formatPresenceTarget, type PresenceTargetRef } from "@fleet-console/protocol/foundation/presence/contract";
import { createPresenceSurface } from "@fleet-console/screen/connection";
import { getServerStorePresence } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

type FlowWindow = {
  layer: ReturnType<typeof createPresenceSurface>;
  views: Map<HTMLElement, string>;
  current?: HTMLElement;
};

const windows = new WeakMap<Document, WeakMap<ServerStore, FlowWindow>>();

function mountFlowView(server: ServerStore, root: HTMLElement, target: string) {
  const doc = root.ownerDocument;
  let stores = windows.get(doc);
  if (!stores) {
    stores = new WeakMap();
    windows.set(doc, stores);
  }
  let flow = stores.get(server);
  if (!flow) {
    flow = { layer: createPresenceSurface(getServerStorePresence(server), doc), views: new Map() };
    stores.set(server, flow);
  }
  const activate = (element: HTMLElement) => {
    if (flow.current === element) return;
    flow.current = element;
    flow.layer.setView({ surface: "flow", target: flow.views.get(element)! });
  };
  // The board is the default view on entry. A docked sheet must not
  // take over on mount, hover, focus restoration or programmatic scrolling.
  flow.views.set(root, target);
  if (!flow.current && !target.startsWith("objective:")) activate(root);
  const onInteraction = (event: Event) => {
    if (event.isTrusted) activate(root);
  };
  const interactions = ["pointerdown", "click", "wheel", "keydown"] as const;
  const onEdit = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof HTMLElement)) return;
    if (!event.target.matches("textarea, input[type=text], input:not([type])") && !event.target.isContentEditable) return;
    if (event.type === "input") activate(root);
    if (flow.current === root) flow.layer.setMode(event.type === "input" ? "editing" : "viewing");
  };
  for (const name of interactions) root.addEventListener(name, onInteraction, { capture: true, passive: true });
  root.addEventListener("input", onEdit, true);
  root.addEventListener("focusout", onEdit, true);
  return {
    registerAnchor(element: HTMLElement, anchor: string) {
      return flow.layer.registerAnchor({ surface: "flow", target, anchor, element });
    },
    dispose() {
      for (const name of interactions) root.removeEventListener(name, onInteraction, true);
      root.removeEventListener("input", onEdit, true);
      root.removeEventListener("focusout", onEdit, true);
      flow.views.delete(root);
      if (!flow.views.size) {
        stores.delete(server);
        flow.layer.dispose();
      } else if (flow.current === root) {
        const board = [...flow.views].find(([, id]) => !id.startsWith("objective:"));
        if (board) activate(board[0]);
        else {
          flow.current = undefined;
          flow.layer.setView(null);
        }
      }
    },
  };
}

type FlowTarget = Extract<PresenceTargetRef, { kind: "board" | "review-queue" | "objective" }>;

export function createFlowPresence(server: ServerStore | null, ref: FlowTarget) {
  const target = formatPresenceTarget(ref);
  if (!server || !target) return null;

  // Child refs attach before their parent. Cards and sections can then
  // mount independently as the user expands or collapses them.
  const entries = new Map<HTMLElement, { anchor: string; release?: () => void }>();
  let view: ReturnType<typeof mountFlowView> | undefined;
  return {
    mount(root: HTMLElement | null) {
      if (!root) return;
      view = mountFlowView(server, root, target);
      for (const [element, entry] of entries) entry.release = view.registerAnchor(element, entry.anchor);
      return () => {
        for (const entry of entries.values()) entry.release?.();
        view?.dispose();
        view = undefined;
      };
    },
    anchor: ref.kind === "review-queue" ? undefined : (element: HTMLElement | null) => {
      if (!element) return;
      const anchor = formatPresenceAnchor(ref.kind === "board"
        ? { kind: "card", cardId: element.dataset.commandBoardCard! }
        : { kind: "section", sectionId: element.dataset.sheetSection! });
      if (!anchor) return;
      const entry = { anchor, release: view?.registerAnchor(element, anchor) };
      entries.set(element, entry);
      return () => {
        entry.release?.();
        entries.delete(element);
      };
    },
  };
}
