import { useSyncExternalStore } from "react";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { memoize } from "../../../../core/client/src/integration/fleet-machines.js";
import { getFleetMachines, subscribeFleet } from "../../../../core/client/src/runtime/fleet.js";
import { readTaskforces, subscribeTaskforces } from "./state.js";

const merged = memoize((): readonly TaskforceSummary[] => {
  const rooms = new Map<string, TaskforceSummary>();
  // 옮겨 가는 동안 두 머신에 다 있는 방은 앞에 서는 대표의 것을 쓴다.
  for (const server of getFleetMachines()) for (const room of readTaskforces(server)) if (!rooms.has(room.id)) rooms.set(room.id, room);
  return [...rooms.values()];
});
export const readFleetTaskforces = (): readonly TaskforceSummary[] => merged(getFleetMachines().map(readTaskforces));

function subscribe(listener: () => void): () => void {
  const offs = [subscribeTaskforces(listener), subscribeFleet(listener)];
  return () => { for (const off of offs) off(); };
}

/** 함대의 모든 방. 방은 대표에 모이고, 옛 머신에 아직 남은 방도 함께 보인다. */
export function useFleetTaskforces(): readonly TaskforceSummary[] {
  return useSyncExternalStore(subscribe, readFleetTaskforces, readFleetTaskforces);
}
