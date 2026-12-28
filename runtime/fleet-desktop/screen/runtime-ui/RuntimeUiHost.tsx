import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
import type { PopupLayerSlot } from "../slots/contract.js";
import {
  decideScreenPopupLayerPlacement,
  type ScreenPopupPlacement,
} from "../slots/popups.js";
import { createSlotValue } from "../slots/slot-value.js";
import { ManagedDetailsDialog } from "./ManagedDetailsDialog.js";
import "./runtime-ui.css";
import type { BridgeManagedConsoleDetails, RuntimeUiController } from "./types.js";

const RUNTIME_UI_PREFERRED_SIZE = { width: 520, height: 520 } as const;
/** Breathing margin around 520px dialogs so a split 600px Console area escalates onto `primary` over the page view. */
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
}

/**
 * Mounts the Desktop runtime-owned management dialog (`openDetails`).
 *
 * Contract §6.3 Rule 1 / SC2 open-time placement check:
 * - Decides ONCE when the dialog opens (never relocating while open).
 * - If `.console-area` fits the dialog comfortably, renders inline inside `.console-area-popup-root`
 *   without acquiring `slots.popups.hold()`.
 * - If `.console-area` is too small or absent, use the primary popup slot.
 */
export function RuntimeUiHost({
  bridge,
  popups,
  controller,
  screenRoot,
}: RuntimeUiHostProps) {
  const state = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.getState(),
    () => controller.getState(),
  );

  const dialogKey = state.dialog?.target ?? null;

  // A Console from before fleets had their own directories can move. The person is shown that once for each, one at a time.
  const offers = useRef(new Set<string>());
  useEffect(() => {
    let active = true;
    const consider = (target: string, details: BridgeManagedConsoleDetails | null): void => {
      if (!active) return;
      if (details?.move?.asked === false) offers.current.add(target);
      else offers.current.delete(target);
      if (offers.current.has(target) && controller.getState().dialog === null) controller.openDetails(target);
    };
    const unsubscribe = bridge.on.managedDetailsChanged(({ target, details }) => consider(target, details));
    // What was found before this document listened.
    for (const target of bridge.bootstrap.managed.targets) {
      bridge.shell.managedGetDetails({ target }).then(({ details }) => consider(target, details), () => undefined);
    }
    return () => { active = false; unsubscribe(); };
  }, [bridge, controller]);
  useEffect(() => {
    const [next] = offers.current;
    if (dialogKey === null && next !== undefined) controller.openDetails(next);
  }, [dialogKey, controller]);

  // Evaluate placement strictly at dialog open time (keyed only by `dialogKey`, never on resize while open).
  const openDecision = useMemo(() => {
    if (dialogKey === null) {
      return { placement: "popup-layer" as const, slot: popups };
    }
    return decideRuntimeUiOpenPlacement(screenRoot, popups, RUNTIME_UI_PREFERRED_SIZE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dialogKey, popups]);

  return (
    <PopupLayerProvider slot={openDecision.slot} screenRoot={screenRoot ?? null}>
      {state.dialog ? (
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
