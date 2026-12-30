import { useSyncExternalStore } from "react";
import { createListenerSet } from "../integration/listener-set.js";
import { getFleetLead, getFleetMachines, subscribeFleet } from "./fleet.js";
import type { ServerStore } from "./server-store.js";

/**
 * 모델과 플러그인 화면에서 고른 머신. 두 화면이 함께 이어 쓰고, 사령관을 열어도 바뀌지 않는다.
 * 저장하지 않으므로 앱을 다시 켜면 대표에서 시작한다.
 */
const MACHINE_CHOICE_RETAIN_KEY = "core:machine-choice";

const changes = createListenerSet();
const choiceOf = (lead: ServerStore): { machine: ServerStore | null } =>
  lead.retain<{ machine: ServerStore | null }>(MACHINE_CHOICE_RETAIN_KEY, () => ({ machine: null }), (choice) => { choice.machine = null; });

export function getChosenMachine(): ServerStore | null {
  const lead = getFleetLead();
  if (!lead) return null;
  const { machine } = choiceOf(lead);
  return machine !== null && getFleetMachines(lead).includes(machine) ? machine : lead;
}

export function chooseMachine(machine: ServerStore | null): void {
  const lead = getFleetLead();
  if (!lead || !machine || !getFleetMachines(lead).includes(machine) || getChosenMachine() === machine) return;
  choiceOf(lead).machine = machine;
  changes.emit();
}

export function subscribeMachineChoice(listener: () => void): () => void {
  const offs = [changes.subscribe(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

export function useChosenMachine(): ServerStore | null {
  return useSyncExternalStore(subscribeMachineChoice, getChosenMachine, getChosenMachine);
}
