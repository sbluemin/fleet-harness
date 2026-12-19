import { createPresenceSurface } from "@fleet-console/screen/connection";
import { getServerStorePresence } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

type Layer = ReturnType<typeof createPresenceSurface>;
type FlowWindow = {
  layer: Layer;
  views: Map<HTMLElement, string>;
  current?: HTMLElement;
};

const windows = new WeakMap<Document, WeakMap<ServerStore, FlowWindow>>();

// A docked sheet and its board coexist. Sheet selection must win regardless
// of React mount order, and closing it must restore the current board.
function selectView(flow: FlowWindow) {
  let active: HTMLElement | undefined;
  for (const [root, target] of flow.views) {
    if (!active || target.startsWith("objective:")) active = root;
  }
  if (active === flow.current) return;
  flow.current = active;
  if (active) flow.layer.setView({ surface: "flow", target: flow.views.get(active)! });
}

export function mountFlowView(server: ServerStore, root: HTMLElement, target: string) {
  const doc = root.ownerDocument;
  let stores = windows.get(doc);
  if (!stores) windows.set(doc, stores = new WeakMap());
  let flow = stores.get(server);
  if (!flow) {
    flow = { layer: createPresenceSurface(getServerStorePresence(server), doc), views: new Map() };
    stores.set(server, flow);
  }
  flow.views.set(root, target);
  selectView(flow);

  function onEdit(event: Event) {
    if (flow?.current !== root || !(event.target instanceof HTMLElement)) return;
    if (!event.target.matches("textarea, input[type=text], input:not([type])") && !event.target.isContentEditable) return;
    flow.layer.setMode(event.type === "input" ? "editing" : "viewing");
  }
  root.addEventListener("input", onEdit, true);
  root.addEventListener("focusout", onEdit, true);
  return {
    registerAnchor(element: HTMLElement, anchor: string) {
      return flow.layer.registerAnchor({ surface: "flow", target, anchor, element });
    },
    dispose() {
      root.removeEventListener("input", onEdit, true);
      root.removeEventListener("focusout", onEdit, true);
      flow.views.delete(root);
      if (flow.views.size) selectView(flow);
      else {
        stores.delete(server);
        flow.layer.dispose();
      }
    },
  };
}
