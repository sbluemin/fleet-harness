import type { DesktopBridgeClient } from "../bridge-client.js";
import type { AppUpdateState, UpdateSlot } from "./contract.js";
import { createSlotValue } from "./slot-value.js";

function updateStateEqual(a: AppUpdateState, b: AppUpdateState): boolean {
  if (a.phase !== b.phase) return false;
  if (a.phase === "idle") return true;
  if (a.phase === "failed" && b.phase === "failed") return a.reason === b.reason;
  if (a.phase === "available" && b.phase === "available") return a.version === b.version;
  if (a.phase === "ready" && b.phase === "ready") return a.version === b.version;
  if (a.phase === "downloading" && b.phase === "downloading") {
    return a.version === b.version && a.progress === b.progress;
  }
  return false;
}

export function createUpdateSlot(
  bridge: DesktopBridgeClient,
): { readonly slot: UpdateSlot | null; readonly dispose: () => void } {
  if (!bridge.bootstrap.updates.enabled) {
    return { slot: null, dispose: () => {} };
  }

  const state = createSlotValue<AppUpdateState>(bridge.bootstrap.updates.state, updateStateEqual);
  const unsub = bridge.on.updatesStateChanged((next) => state.set(next));

  const slot: UpdateSlot = {
    state,
    async check() {
      await bridge.updates.check();
    },
    async download() {
      await bridge.updates.download();
    },
    async install() {
      await bridge.updates.install();
    },
  };

  return {
    slot,
    dispose() {
      unsub();
    },
  };
}
