import { useCallback } from "react";
import {
  managedDisplayState,
  type ConsoleLifecycleAction,
  type ConsoleManagedDisplayState,
  type ConsoleManagedPhase,
} from "@fleet-console/protocol/lifecycle/management";
import type { ManagedServerState } from "../../../../slots/index.js";
import { useOptionalScreenSlots, useOptionalSlotValue } from "./screen-context.js";
import type { ServerStore } from "./server-store.js";
import { serverStatusMessageKey } from "./server-navigation.js";

const EMPTY_STATES: ReadonlyMap<string, ManagedServerState> = new Map();
const EMPTY_TARGETS: readonly string[] = [];
const EMPTY_ACTIONS: readonly ConsoleLifecycleAction[] = [];

const DISPLAY_STATE_LABEL = {
  stopped: "chrome.consoles.lifecycle.stopped",
  starting: "chrome.consoles.lifecycle.starting",
  stopping: "chrome.consoles.lifecycle.stopping",
  failed: "chrome.consoles.lifecycle.failed",
  installing: "chrome.consoles.lifecycle.installing",
  restarting: "chrome.consoles.lifecycle.restarting",
  updating: "chrome.consoles.lifecycle.updating",
  moving: "chrome.consoles.lifecycle.moving",
} as const satisfies Record<Exclude<ConsoleManagedDisplayState, "running">, string>;

export function isManagedTransitioningState(state: ConsoleManagedDisplayState | null): boolean {
  return state === "starting"
    || state === "stopping"
    || state === "installing"
    || state === "restarting"
    || state === "updating"
    || state === "moving";
}

/** 관리 상태와 허용 명령은 전송 연결의 재시도 여부와 별개다. */
export function useManagedServer(store: ServerStore | null) {
  const managed = useOptionalScreenSlots()?.shell.managed;
  const targets = useOptionalSlotValue(managed?.targets ?? null, EMPTY_TARGETS);
  const states = useOptionalSlotValue(managed?.states ?? null, EMPTY_STATES);
  const status = useOptionalSlotValue(store?.connection.status ?? null, "open");
  const managesTarget = useCallback((id: string) => targets.includes(id), [targets]);
  const isManaged = !!store && store.connection.accessPath !== "remote" && managesTarget(store.id);
  const state = isManaged ? states.get(store.id) : null;
  const lifecycle = state?.lifecycle;
  const phase: ConsoleManagedPhase | null = state?.phase ?? null;
  const displayState = state ? managedDisplayState({ lifecycle: state.lifecycle, phase }) : null;
  const label = displayState && displayState !== "running" ? DISPLAY_STATE_LABEL[displayState] : null;
  return {
    isManaged,
    state,
    managesTarget,
    lifecycle,
    phase,
    displayState,
    label,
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
