import { createContext, useContext, type ReactNode } from "react";
import { useFleetLead } from "./fleet.js";
import type { ServerStore } from "./server-store.js";

/** `undefined`는 감싼 것이 없다는 뜻이다. */
const MachineContext = createContext<ServerStore | null | undefined>(undefined);

/** 안쪽이 이 머신의 것을 읽고 이 머신에 보낸다. 머신이 바뀌어도 안쪽을 새로 세우지 않는다. */
export function MachineScope({ machine, children }: { readonly machine: ServerStore | null; readonly children: ReactNode }) {
  return <MachineContext.Provider value={machine ?? undefined}>{children}</MachineContext.Provider>;
}

/** 가장 가까운 `MachineScope`의 머신. 감싼 것이 없으면 함대의 대표다. */
export function useMachine(): ServerStore | null {
  const scoped = useContext(MachineContext);
  const lead = useFleetLead();
  return scoped === undefined ? lead : scoped;
}
