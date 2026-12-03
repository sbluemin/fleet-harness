import { useEffect, useSyncExternalStore } from "react";
import type { AppUpdateState } from "../../../../slots/index.js";
import { useOptionalScreenSlots } from "../runtime/screen-context.js";
import { getScreenSlots } from "../runtime/screen-runtime.js";
import { createListenerSet } from "./listener-set.js";

export type DesktopShellUpdateStage = "idle" | "available" | "downloading" | "ready" | "error";

export interface DesktopShellUpdate {
  readonly stage: DesktopShellUpdateStage;
  readonly version: string | null;
  readonly percent: number | null;
  readonly failure: string | null;
}

export type DesktopShellUpdateCommand = "check" | "download" | "restart";

const IDLE: DesktopShellUpdate = { stage: "idle", version: null, percent: null, failure: null };

let snapshot: DesktopShellUpdate = IDLE;
const listeners = createListenerSet();
let unsubscribeSlot: (() => void) | null = null;

function mapAppUpdateState(state: AppUpdateState): DesktopShellUpdate {
  switch (state.phase) {
    case "idle":
      return IDLE;
    case "available":
      return { stage: "available", version: state.version, percent: null, failure: null };
    case "downloading":
      return {
        stage: "downloading",
        version: state.version,
        percent: state.progress === null ? null : Math.max(0, Math.min(100, Math.round(state.progress * 100))),
        failure: null,
      };
    case "ready":
      return { stage: "ready", version: state.version, percent: 100, failure: null };
    case "failed":
      return { stage: "error", version: null, percent: null, failure: state.reason };
  }
}

function publish(next: DesktopShellUpdate): void {
  if (
    snapshot.stage === next.stage
    && snapshot.version === next.version
    && snapshot.percent === next.percent
    && snapshot.failure === next.failure
  ) {
    return;
  }
  snapshot = next;
  listeners.emit();
}

/** `mountScreen`이 `slots.updates`를 바인딩한다. */
export function bindDesktopShellUpdateSlot(): () => void {
  unsubscribeSlot?.();
  unsubscribeSlot = null;
  const updates = getScreenSlots()?.updates ?? null;
  if (!updates) {
    publish(IDLE);
    return () => undefined;
  }
  const sync = (): void => {
    publish(mapAppUpdateState(updates.state.get()));
  };
  sync();
  unsubscribeSlot = updates.state.subscribe(sync);
  return () => {
    unsubscribeSlot?.();
    unsubscribeSlot = null;
    publish(IDLE);
  };
}

export function useDesktopShellUpdate(reloadToken = 0): DesktopShellUpdate {
  const slots = useOptionalScreenSlots();
  const state = useSyncExternalStore(listeners.subscribe, () => snapshot, () => snapshot);

  useEffect(() => {
    const updates = slots?.updates ?? null;
    if (!updates) return;
    publish(mapAppUpdateState(updates.state.get()));
    const off = updates.state.subscribe(() => {
      publish(mapAppUpdateState(updates.state.get()));
    });
    return off;
  }, [reloadToken, slots]);

  return state;
}

/** 옛 SSE `desktop:shell-update` 이벤트 수신 호환(새 화면은 `slots.updates`만 읽는다). */
export function applyDesktopShellUpdateSnapshot(_value: unknown): void {
  // no-op: updates 자리에서 직접 구독한다.
}

export async function requestDesktopShellUpdate(command: DesktopShellUpdateCommand): Promise<boolean> {
  const updates = getScreenSlots()?.updates ?? null;
  if (!updates) return false;
  try {
    if (command === "check") {
      await updates.check();
      return true;
    }
    if (command === "download") {
      if (!updates.download) return false;
      await updates.download();
      return true;
    }
    await updates.install();
    return true;
  } catch {
    return false;
  }
}
