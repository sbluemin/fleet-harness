import {
  formatPresenceAnchor,
  formatPresenceTarget,
  type PresenceConversationScope,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import type { ServerStore } from "../../../../../../core/client/src/runtime/server-store.js";

interface ConversationPanel {
  registerAnchor(row: { anchor: string; element: Element }): () => void;
  activate(mode: "editing"): void;
  setMode(mode: "viewing"): void;
  dispose(): void;
}

type SharedSurface = {
  registerTarget(view: { surface: PresenceSurface; target: string; element: HTMLElement }): ConversationPanel;
};

// Virtual keys are shared across windows. Live placeholders and local dividers
// have no stable counterpart on another device. Escape composite IDs without
// collapsing an action's index or matching two different rows.
function rowAnchor(key: string) {
  if (/^(?:live|superseded|taskforce-unread-boundary)(?:$|:)/u.test(key)) return null;
  return formatPresenceAnchor({ kind: "entry", entryId: key.replaceAll("_", "__").replaceAll(":", "_c") });
}

export function bindConversationPresence(
  getServerStorePresenceSurface: (store: ServerStore, doc: Document) => SharedSurface,
  store: ServerStore,
  surface: PresenceSurface,
  scope: PresenceConversationScope,
  conversationId: string,
  element: HTMLElement,
) {
  const target = formatPresenceTarget({ kind: "conversation", scope, conversationId });
  if (!target) return null;
  const layer = getServerStorePresenceSurface(store, element.ownerDocument);
  const panel = layer.registerTarget({ surface, target, element });

  // Mounted overscan and pinned rows can be well outside the visible log.
  // The shared pointer layer additionally checks clipping and hit testing.
  const rows = new Map<Element, { anchor: string; release?: () => void }>();
  const Observer = element.ownerDocument.defaultView?.IntersectionObserver;
  const observer = Observer && new Observer(entries => {
    for (const entry of entries) {
      const row = entry.target;
      const binding = rows.get(row);
      if (!binding) continue;
      if (!entry.isIntersecting || entry.intersectionRatio === 0) {
        binding.release?.();
        binding.release = undefined;
      } else {
        binding.release ??= panel.registerAnchor({ anchor: binding.anchor, element: row });
      }
    }
  }, { threshold: Number.EPSILON });

  return {
    observe(key: string, row: HTMLElement) {
      const anchor = rowAnchor(key);
      if (!anchor || !observer) return;
      rows.set(row, { anchor });
      observer.observe(row);
    },
    unobserve(row: HTMLElement) {
      observer?.unobserve(row);
      rows.get(row)?.release?.();
      rows.delete(row);
    },
    editing() { panel.activate("editing"); },
    viewing() { panel.setMode("viewing"); },
    dispose() {
      observer?.disconnect();
      for (const row of rows.values()) row.release?.();
      rows.clear();
      panel.dispose();
    },
  };
}
