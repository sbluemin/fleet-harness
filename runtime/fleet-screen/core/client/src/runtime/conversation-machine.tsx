import { useSyncExternalStore, type ReactNode } from "react";
import { createListenerSet } from "../integration/listener-set.js";
import { getFleetLead, getFleetMachines, subscribeFleet } from "./fleet.js";
import { MachineScope } from "./machine-scope.js";
import type { ServerStore } from "./server-store.js";

/**
 * 가운데 칸의 대화가 이어진 머신. 대화를 여는 쪽만 옮기고, 대화 칸과 그 오른쪽 패널, 그 대화의 브라우저를 여는 단추만 읽는다.
 * 사이드바, 결정, 설정처럼 대화가 아닌 화면은 이것을 읽지 않는다(`tests/one-fleet-boundary.test.ts`가 막는다).
 */
const CONVERSATION_MACHINE_RETAIN_KEY = "workbench:conversation-machine";

interface Place { machine: ServerStore | null }

const changes = createListenerSet();
const moves = new Set<(machine: ServerStore, previous: ServerStore) => void>();

const placeOf = (lead: ServerStore): Place => lead.retain<Place>(CONVERSATION_MACHINE_RETAIN_KEY, () => ({ machine: null }), (place) => { place.machine = null; });

/** 연 대화가 없거나 그 머신이 함대에서 빠졌으면 대표다. */
export function getConversationMachine(): ServerStore | null {
  const lead = getFleetLead();
  if (!lead) return null;
  const { machine } = placeOf(lead);
  return machine !== null && getFleetMachines(lead).includes(machine) ? machine : lead;
}

/** 이 머신의 대화를 연다. 앞 대화가 다른 머신이면 그 선택은 거둔다. 열린 대화는 언제나 하나다. */
export function moveConversation(machine: ServerStore | null): void {
  const lead = getFleetLead();
  const previous = getConversationMachine();
  if (!machine || !lead || !previous || machine === previous || !getFleetMachines(lead).includes(machine)) return;
  placeOf(lead).machine = machine;
  for (const listener of [...moves]) listener(machine, previous);
  changes.emit();
}

/** 대화가 다른 머신으로 옮겨 갈 때, 화면이 다시 그려지기 전에 부른다. */
export function onConversationMoved(listener: (machine: ServerStore, previous: ServerStore) => void): () => void {
  moves.add(listener);
  return () => { moves.delete(listener); };
}

export function subscribeConversationMachine(listener: () => void): () => void {
  const offs = [changes.subscribe(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

export function useConversationMachine(): ServerStore | null {
  return useSyncExternalStore(subscribeConversationMachine, getConversationMachine, getConversationMachine);
}

/** 대화 칸과 오른쪽 패널을 감싼다. */
export function ConversationScope({ children }: { readonly children: ReactNode }) {
  return <MachineScope machine={useConversationMachine()}>{children}</MachineScope>;
}
