import { formatPresenceAnchor, formatPresenceTarget } from "@fleet-console/protocol/foundation/presence/contract";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { mountFlowView } from "./flow-presence.js";

// Grouping by commodore still shows a single board with multiple lanes.
// Only an explicit single-owner filter narrows its audience to that owner.
export function createBoardPresence(server: ServerStore | null, triage: boolean, owner?: string) {
  const target = formatPresenceTarget(triage
    ? { kind: "review-queue", scopeId: owner ?? "all" }
    : { kind: "board", boardId: owner ?? "unified" });
  if (!server || !target) return null;

  // Child refs attach before their parent; later cards can mount independently.
  const cards = new Map<HTMLElement, { anchor: string; release?: () => void }>();
  let view: ReturnType<typeof mountFlowView> | undefined;
  return {
    root(element: HTMLElement | null) {
      if (!element) return;
      view = mountFlowView(server, element, target);
      for (const [card, entry] of cards) entry.release = view.registerAnchor(card, entry.anchor);
      return () => {
        for (const entry of cards.values()) entry.release?.();
        view?.dispose();
        view = undefined;
      };
    },
    card: triage ? undefined : (element: HTMLElement | null) => {
      if (!element) return;
      const anchor = formatPresenceAnchor({ kind: "card", cardId: element.dataset.commandBoardCard! });
      if (!anchor) return;
      cards.set(element, { anchor, release: view?.registerAnchor(element, anchor) });
      return () => {
        cards.get(element)?.release?.();
        cards.delete(element);
      };
    },
  };
}
