import { useCallback, useMemo, useSyncExternalStore } from "react";

import { getServerConsoleState, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import { useFleetMachines } from "../../../../core/client/src/runtime/fleet.js";

/** 함대에서 지금 연 목표와 그 주인. 열린 대화는 하나라 머신 가운데 많아야 하나가 가진다. */
export function useOpenObjective(): { readonly objectiveId: string; readonly commodoreId: string | null } | null {
  const machines = useFleetMachines();
  const on = useCallback((listener: () => void) => {
    const offs = machines.map((server) => subscribeServerConsoleState(server, listener));
    return () => { for (const off of offs) off(); };
  }, [machines]);
  const read = useCallback(() => {
    for (const server of machines) {
      const { activeObjectiveId: id, objectiveRecords } = getServerConsoleState(server);
      if (id !== null) return JSON.stringify([id, objectiveRecords.find((record) => record.id === id)?.commodoreId ?? null]);
    }
    return null;
  }, [machines]);
  const open = useSyncExternalStore(on, read, read);
  return useMemo(() => {
    if (open === null) return null;
    const [objectiveId, commodoreId] = JSON.parse(open) as [string, string | null];
    return { objectiveId, commodoreId };
  }, [open]);
}
