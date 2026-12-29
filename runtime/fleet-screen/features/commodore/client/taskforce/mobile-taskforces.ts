import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { watchServer } from "../../../../core/client/src/integration/objective-records-sse.js";
import { useFleetLead } from "../../../../core/client/src/runtime/fleet-lead.js";
import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../../core/client/src/runtime/server-bucket.js";
import { readTaskforces, subscribeTaskforces, useTaskforces } from "./state.js";

/** 폰 목록에는 함대 콘솔의 방과 지금 보는 머신에 아직 남은 방을 함께 놓는다. */
export function useMobileTaskforces(): readonly TaskforceSummary[] {
  const local = useTaskforces();
  const here = useOptionalActiveServerStore() ?? getActiveServer();
  const lead = useFleetLead();
  const home = lead === here ? null : lead;
  const subscribe = useCallback((notify: () => void) => {
    if (!home) return () => {};
    const off = subscribeTaskforces(notify, home);
    // 처음 보는 본체도 목록을 읽고 이후 사건과 재연결을 받는다.
    const release = watchServer(home);
    return () => { off(); release(); };
  }, [home]);
  const shared = useSyncExternalStore(subscribe, () => home && readTaskforces(home), () => null);
  return useMemo(() => {
    if (!shared?.length) return local;
    if (!local.length) return shared;
    const ids = new Set(shared.map((room) => room.id));
    return [...shared, ...local.filter((room) => !ids.has(room.id))];
  }, [shared, local]);
}
