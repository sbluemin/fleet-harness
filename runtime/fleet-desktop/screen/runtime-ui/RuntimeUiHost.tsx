import { PopupLayerProvider } from "@fleet-console/ui/popup-layer";
import { useSyncExternalStore } from "react";

import type { DesktopBridgeClient } from "../bridge-client.js";
import type { PopupLayerSlot } from "../slots/contract.js";
import { AddManagedDialog } from "./AddManagedDialog.js";
import { ManagedDetailsDialog } from "./ManagedDetailsDialog.js";
import "./runtime-ui.css";
import type { RuntimeUiController } from "./types.js";

export interface RuntimeUiHostProps {
  readonly bridge: DesktopBridgeClient;
  readonly popups: PopupLayerSlot;
  readonly controller: RuntimeUiController;
  readonly screenRoot?: HTMLElement | null;
  readonly onManagedAdded?: (target: string) => void;
}

/**
 * Mounts Desktop runtime-owned dialogs (`openAddManaged`, `openDetails`) into the
 * popup layer (`@fleet-console/ui/popup-layer`, `hold()`).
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

  return (
    <PopupLayerProvider slot={popups} screenRoot={screenRoot ?? null}>
      {state.dialog?.kind === "add-managed" ? (
        <AddManagedDialog
          bridge={bridge}
          locale={state.locale}
          onClose={() => controller.close()}
          {...(onManagedAdded ? { onAdded: onManagedAdded } : {})}
        />
      ) : null}
      {state.dialog?.kind === "managed-details" ? (
        <ManagedDetailsDialog
          bridge={bridge}
          target={state.dialog.target}
          locale={state.locale}
          onClose={() => controller.close()}
        />
      ) : null}
    </PopupLayerProvider>
  );
}
