// MIGRATION: 모든 값을 서버별 버킷에서 `useMachine()`으로 읽게 바꾸고 이 파일을 지운다.
import { useEffect, useState } from "react";
import { useFleetLead } from "./fleet.js";
import { useMachine } from "./machine-scope.js";
import type { ServerStore } from "./server-store.js";
export function useOtherServer(): ServerStore | null {
  const machine = useMachine();
  const lead = useFleetLead();
  return machine !== lead ? machine : null;
}
export function useOtherServerValue<T>(server: ServerStore | null, load: (server: ServerStore) => Promise<T>): T | null {
  const [held, setHeld] = useState<{ readonly server: ServerStore; readonly value: T } | null>(null);
  useEffect(() => {
    if (!server) return undefined;
    let live = true;
    load(server).then((value) => { if (live) setHeld({ server, value }); }, () => undefined);
    return () => { live = false; };
  }, [load, server]);
  return held !== null && held.server === server ? held.value : null;
}
