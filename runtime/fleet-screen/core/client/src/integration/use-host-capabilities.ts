import { useMemo, useRef } from "react";
import { useRailEntries } from "../chrome/pane/pane-registry.js";
import { useMachine } from "../runtime/machine-scope.js";
import { createHostCapabilities } from "./feature-capabilities.js";

/** 가장 가까운 `MachineScope`의 머신에 묶인 능력. */
export function useHostCapabilities(resync?: () => void) {
  const railBindings = useRailEntries();
  const server = useMachine();
  const resyncRef = useRef(resync);
  resyncRef.current = resync;
  return useMemo(
    () => createHostCapabilities(() => resyncRef.current?.(), { railBindings, server }),
    [railBindings, server],
  );
}
