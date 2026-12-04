import { useCallback } from "react";
import type { ConsoleLifecycleAction } from "@fleet-console/protocol/lifecycle/management";
import type { ManagedServerState } from "../../../../slots/index.js";
import { useOptionalScreenSlots, useOptionalSlotValue } from "./screen-context.js";
import type { ServerStore } from "./server-store.js";
import { serverStatusMessageKey } from "./server-navigation.js";

const EMPTY_STATES: ReadonlyMap<string, ManagedServerState> = new Map();
const EMPTY_TARGETS: readonly string[] = [];
const EMPTY_ACTIONS: readonly ConsoleLifecycleAction[] = [];
const LIFECYCLE_LABEL = {
  stopped: "screen.servers.stopped",
  starting: "chrome.consoles.lifecycle.starting",
  stopping: "chrome.hosts.stopping",
  failed: "chrome.consoles.lifecycle.failed",
} as const;

/** 관리 상태와 허용 명령은 전송 연결의 재시도 여부와 별개다. */
export function useManagedServer(store: ServerStore | null) {
  const managed = useOptionalScreenSlots()?.shell.managed;
  const targets = useOptionalSlotValue(managed?.targets ?? null, EMPTY_TARGETS);
  const states = useOptionalSlotValue(managed?.states ?? null, EMPTY_STATES);
  const status = useOptionalSlotValue(store?.connection.status ?? null, "open");
  const managesTarget = useCallback((id: string) => targets.includes(id), [targets]);
  const isManaged = !!store && managesTarget(store.id);
  const state = isManaged ? states.get(store.id) : null;
  const lifecycle = state?.lifecycle;
  const label = lifecycle && lifecycle !== "running" ? LIFECYCLE_LABEL[lifecycle] : null;
  return {
    isManaged, managesTarget, lifecycle, label,
    statusLabel: label ?? serverStatusMessageKey(status),
    actions: state?.actions ?? EMPTY_ACTIONS,
    canCreate: !isManaged || (!label && status === "open"),
  };
}

export const managedActionLabel = {
  start: "screen.servers.managedStart",
  restart: "screen.servers.managedRestart",
  stop: "screen.servers.managedStop",
} as const;
