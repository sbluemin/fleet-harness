import { useCallback, useSyncExternalStore } from "react";
import { getFleetMachines, onEveryMachine, subscribeFleet } from "../runtime/fleet.js";
import { useOptionalScreenSlots } from "../runtime/screen-context.js";
import type { ServerStore } from "../runtime/server-store.js";
import { useViewMode } from "./view-mode-store.js";

function subscribe(listener: () => void): () => void {
  const offs = [subscribeFleet(listener), onEveryMachine((server) => server.connection.status.subscribe(listener))];
  return () => { for (const off of offs) off(); };
}

/**
 * 대표가 끊기면 화면 전체를 덮는가. 이 기기의 함대로 돌아갈 길이 있거나 함대의 다른 머신이 살아 있으면 덮지 않는다.
 * 그때는 대표의 대화도 다른 머신처럼 대화 칸에서만 연결을 되살린다.
 */
export function useLeadCoversScreen(lead: ServerStore | null): boolean {
  const home = useOptionalScreenSlots()?.connections.home ?? null;
  const mobile = useViewMode().effective === "mobile";
  const read = useCallback(() => getFleetMachines(lead).some((server) => server !== lead && server.connection.status.get() === "open"), [lead]);
  const otherMachineOpen = useSyncExternalStore(subscribe, read, read);
  return !otherMachineOpen && (home === null || lead?.connection === home || mobile);
}
