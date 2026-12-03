import { useMemo, useRef } from "react";
import { useRailEntries } from "../chrome/pane/pane-registry.js";
import { useOptionalScreenRuntime } from "../runtime/screen-context.js";
import { createHostCapabilities } from "./feature-capabilities.js";

export function useHostCapabilities(resync?: () => void) {
  const railBindings = useRailEntries();
  const screenRuntime = useOptionalScreenRuntime();
  const serverAccess = screenRuntime?.serverAccess;
  const resyncRef = useRef(resync);
  resyncRef.current = resync;
  return useMemo(
    () => createHostCapabilities(() => resyncRef.current?.(), { railBindings, servers: serverAccess }),
    [railBindings, serverAccess],
  );
}
