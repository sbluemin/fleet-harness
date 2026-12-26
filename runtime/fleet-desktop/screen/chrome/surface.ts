import type { ChromeBridgeClient, ChromeLang, ChromeSnapshot, ChromeSurfaceRef } from "../../bridge/chrome.js";
import type { BridgePageBounds } from "../bridge-client.js";
import type { SlotValue } from "../slots/contract.js";
import { createAppSchemeRemoteFrameSource, resolveChromeRemoteStreamControl } from "./remote-frame-source.js";

export function boundsEqual(a: BridgePageBounds | null, b: BridgePageBounds | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function resolveChromeLang(locale: string): ChromeLang {
  return locale.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function emptyChromeSnapshot(
  initial: Pick<ChromeSnapshot, "surface" | "lang" | "platform" | "mode">,
  leading: number,
  trailing: number,
): ChromeSnapshot {
  return {
    ...initial,
    chrome: null,
    spaceId: "default",
    pinned: false,
    orientation: initial.mode === "pane" ? "horizontal" : "vertical",
    autoExpand: initial.mode === "window",
    leading,
    trailing,
    zoom: 1,
    busy: false,
    notice: null,
    info: null,
    suggest: null,
    captureAvailable: false,
    importUnavailable: false,
    draft: null,
    control: null,
    passwordPrompt: null,
    passwordPicker: null,
    viewOnly: null,
  };
}

/** Keep the subscription separate from disposal: both hosts unmount Chrome in between. */
export function bindRemoteFrames(
  surface: ChromeSurfaceRef,
  actions: ChromeBridgeClient,
  snapshotSlot: SlotValue<ChromeSnapshot>,
  useDefault: boolean,
) {
  const remoteStreamControl = resolveChromeRemoteStreamControl(actions);
  const ownedRemoteFrames =
    useDefault
      ? createAppSchemeRemoteFrameSource({
          surface,
          openRemoteFrames: (input) => actions.openRemoteFrames(input),
          ...(remoteStreamControl ? { remoteStreamControl } : {}),
        })
      : null;
  const syncOwnedRemoteTab = (snapshot: ChromeSnapshot | null): void => {
    if (!ownedRemoteFrames) return;
    const nextTabId =
      snapshot?.viewOnly?.status === "connected" && snapshot.chrome?.activeTabId
        ? snapshot.chrome.activeTabId
        : null;
    ownedRemoteFrames.setActiveTab(nextTabId);
  };
  syncOwnedRemoteTab(snapshotSlot.get());
  const unsubOwnedRemoteFrames = ownedRemoteFrames
    ? snapshotSlot.subscribe(() => syncOwnedRemoteTab(snapshotSlot.get()))
    : null;
  return { ownedRemoteFrames, unsubOwnedRemoteFrames };
}
