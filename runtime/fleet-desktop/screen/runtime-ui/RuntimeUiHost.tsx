import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { useMemo, useSyncExternalStore } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
import type { PopupLayerSlot } from "../slots/contract.js";
import {
  decideScreenPopupLayerPlacement,
  type ScreenPopupPlacement,
} from "../slots/popups.js";
import { createSlotValue } from "../slots/slot-value.js";
import { AddManagedDialog } from "./AddManagedDialog.js";
import { ManagedDetailsDialog } from "./ManagedDetailsDialog.js";
import "./runtime-ui.css";
import type { RuntimeUiController } from "./types.js";

const RUNTIME_UI_PREFERRED_SIZE = { width: 480, height: 520 } as const;
const RUNTIME_UI_ADD_PREFERRED_SIZE = { width: 520, height: 520 } as const;
/** Breathing margin around 480px dialogs so a split 600px Console area escalates onto `primary` over the page view. */
const RUNTIME_UI_CONSOLE_MARGIN_PX = 80;

function createInlineConsoleAreaSlot(rootElement: HTMLElement): PopupLayerSlot {
  const root = createSlotValue<HTMLElement | null>(rootElement);
  return {
    root,
    hold: () => () => undefined,
    show: () => () => undefined,
  };
}

function decideRuntimeUiOpenPlacement(
  screenRoot: HTMLElement | null | undefined,
  layerSlot: PopupLayerSlot,
  preferredSize: { readonly width: number; readonly height: number } = RUNTIME_UI_PREFERRED_SIZE,
): { readonly placement: ScreenPopupPlacement; readonly slot: PopupLayerSlot } {
  const doc = screenRoot?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const consoleArea = doc?.querySelector<HTMLElement>(".console-area") ?? null;
  const consoleAreaPopupRoot =
    consoleArea?.querySelector<HTMLElement>(":scope > .console-area-popup-root") ?? null;
  if (!consoleArea || !consoleAreaPopupRoot) {
    return { placement: "popup-layer", slot: layerSlot };
  }
  const rect = consoleArea.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { placement: "popup-layer", slot: layerSlot };
  }
  const placement = decideScreenPopupLayerPlacement({
    preferredSize,
    consoleAreaRect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    marginPx: RUNTIME_UI_CONSOLE_MARGIN_PX,
  });
  if (placement === "inline") {
    return { placement: "inline", slot: createInlineConsoleAreaSlot(consoleAreaPopupRoot) };
  }
  return { placement: "popup-layer", slot: layerSlot };
}

export interface RuntimeUiHostProps {
  readonly bridge: DesktopBridgeClient;
  readonly popups: PopupLayerSlot;
  readonly controller: RuntimeUiController;
  readonly screenRoot?: HTMLElement | null;
  readonly onManagedAdded?: (target: string) => void;
}

/**
 * Mounts Desktop runtime-owned dialogs (`openAddManaged`, `openDetails`).
 *
 * Contract §6.3 Rule 1 / SC2 open-time placement check:
 * - Decides ONCE when the dialog opens (never relocating while open).
 * - If `.console-area` fits the dialog comfortably, renders inline inside `.console-area-popup-root`
 *   without acquiring `slots.popups.hold()`.
 * - If `.console-area` is too narrow/short (e.g. browser pane open in a 1000–1200px window where
 *   `.console-area` sits at 600px) or absent, escalates onto `slots.popups` (`primary` slot, `hold()`)
 *   so the dialog floats cleanly across the Console / native browser page boundary.
 */
export function RuntimeUiHost({
  bridge,
  popups,
  controller,
  screenRoot,
  onManagedAdded,
}: RuntimeUiHostProps) {
  const state = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.getState(),
    () => controller.getState(),
  );

  const dialogKey = state.dialog === null
    ? null
    : state.dialog.kind === "managed-details"
      ? `managed-details:${state.dialog.target}`
      : state.dialog.kind;

  // Evaluate placement strictly at dialog open time (keyed only by `dialogKey`, never on resize while open).
  const openDecision = useMemo(() => {
    if (dialogKey === null) {
      return { placement: "popup-layer" as const, slot: popups };
    }
    const preferredSize = dialogKey === "add-managed"
      ? RUNTIME_UI_ADD_PREFERRED_SIZE
      : RUNTIME_UI_PREFERRED_SIZE;
    return decideRuntimeUiOpenPlacement(screenRoot, popups, preferredSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogKey, popups]);

  return (
    <PopupLayerProvider slot={openDecision.slot} screenRoot={screenRoot ?? null}>
      {state.dialog?.kind === "add-managed" ? (
        <AddManagedDialog
          bridge={bridge}
          locale={state.locale}
          placement={openDecision.placement}
          onClose={() => controller.close()}
          {...(state.dialog.onBack ? { onBack: state.dialog.onBack } : {})}
          {...(onManagedAdded ? { onAdded: onManagedAdded } : {})}
        />
      ) : null}
      {state.dialog?.kind === "managed-details" ? (
        <ManagedDetailsDialog
          bridge={bridge}
          target={state.dialog.target}
          locale={state.locale}
          placement={openDecision.placement}
          onClose={() => controller.close()}
        />
      ) : null}
    </PopupLayerProvider>
  );
}
