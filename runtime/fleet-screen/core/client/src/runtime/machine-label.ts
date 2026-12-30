import { useFleetMachines } from "./fleet.js";
import { useOptionalSlotValue } from "./screen-context.js";
import type { ServerStore } from "./server-store.js";

/** 사람이 읽는 머신 이름. */
export const machineLabelOf = (server: ServerStore): string => server.connection.label.get().trim() || server.id;

export function useMachineLabel(server: ServerStore | null): string {
  return useOptionalSlotValue(server?.connection.label ?? null, "").trim() || server?.id || "";
}

/** 함대에 머신이 둘 이상일 때만 이름을 돌려준다. 하나뿐이면 화면에 머신을 적지 않는다. */
export function useShownMachineLabel(server: ServerStore | null): string | null {
  const many = useFleetMachines().length > 1;
  const label = useMachineLabel(server);
  return many && server ? label : null;
}
