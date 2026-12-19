import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
import {
  formatPresenceAnchor,
  formatPresenceTarget,
  type PresenceConversationScope,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import type { ServerStore } from "../../../../../../core/client/src/runtime/server-store.js";
import { getServerStorePresenceSurface } from "../../../../../../core/client/src/runtime/server-presence.js";
import { ConversationPresenceSurface } from "../../../../../../core/client/src/runtime/screen-context.js";
import type { AgentConversationProps } from "../../../../shared/chat-renderer.js";

export function useConversationPresence(
  store: ServerStore | null,
  address: AgentConversationProps["presence"],
  root: RefObject<HTMLElement | null>,
  mounted: RefObject<Map<string, HTMLElement>>,
) {
  const surface = useContext(ConversationPresenceSurface);
  const binding = useRef<ReturnType<typeof bindConversationPresence>>(null);
  const { scope, conversationId } = address ?? {};
  useLayoutEffect(() => {
    if (!store || !surface || !scope || !conversationId || !root.current) return;
    const next = bindConversationPresence(store, surface, scope, conversationId, root.current);
    if (!next) return;
    binding.current = next;
    // Child refs attach before layout effects. Rebind retained rows on room or server changes.
    for (const [key, row] of mounted.current) next.observe(key, row);
    return () => {
      binding.current = null;
      next.dispose();
    };
  }, [store, surface, scope, conversationId, root, mounted]);
  return binding;
}

// Virtual keys are shared across windows. Live placeholders and local dividers
// have no stable counterpart on another device. Escape composite IDs without
// collapsing an action's index or matching two different rows.
function rowAnchor(key: string) {
  if (/^(?:live|superseded|taskforce-unread-boundary)(?:$|:)/u.test(key)) return null;
  return formatPresenceAnchor({ kind: "entry", entryId: key.replaceAll("_", "__").replaceAll(":", "_c") });
}

function bindConversationPresence(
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

  const onComposerEvent = (event: Event) => {
    if (!event.isTrusted || !(event.target instanceof HTMLElement)) return;
    if (!event.target.matches(".group-chat-dock-composer .fc-composer-input[contenteditable]")) return;
    if (event.type === "input") panel.activate("editing");
    else panel.setMode("viewing");
  };
  element.addEventListener("input", onComposerEvent, true);
  element.addEventListener("focusout", onComposerEvent, true);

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
    viewing() { panel.setMode("viewing"); },
    dispose() {
      element.removeEventListener("input", onComposerEvent, true);
      element.removeEventListener("focusout", onComposerEvent, true);
      observer?.disconnect();
      for (const row of rows.values()) row.release?.();
      rows.clear();
      panel.dispose();
    },
  };
}
