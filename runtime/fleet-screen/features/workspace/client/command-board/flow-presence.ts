import { formatPresenceAnchor, formatPresenceTarget, type PresenceTargetRef } from "@fleet-console/protocol/foundation/presence/contract";
import { getServerStorePresenceSurface } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";

type FlowTarget = Extract<PresenceTargetRef, { kind: "board" | "review-queue" | "objective" }>;

export function createFlowPresence(server: ServerStore | null, ref: FlowTarget) {
  const target = formatPresenceTarget(ref);
  if (!server || !target) return null;

  // React attaches child refs before the parent. Cards and sections can
  // then mount independently as the user expands or collapses them.
  const entries = new Map<HTMLElement, { anchor: string; release?: () => void }>();
  let panel: ReturnType<ReturnType<typeof getServerStorePresenceSurface>["registerTarget"]> | undefined;
  return {
    mount(root: HTMLElement | null) {
      if (!root) return;
      const layer = getServerStorePresenceSurface(server, root.ownerDocument);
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
