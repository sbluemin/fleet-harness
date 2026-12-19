import type { CompanionResumeTarget } from "@fleet-console/protocol/desktop/companion-resume";
import { useGlobalSettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { useOptionalActiveServerStore, useOptionalScreenRuntime, useOptionalSlotValue } from "../runtime/screen-context.js";

export function useCompanionResume(): ((target: CompanionResumeTarget) => void) | null {
  const runtime = useOptionalScreenRuntime();
  const companion = runtime?.slots.shell.companion;
  const server = useOptionalActiveServerStore();
  const enabled = useOptionalSlotValue(companion?.enabled ?? null, false);
  const status = useOptionalSlotValue(server?.connection.status ?? null, "closed");
  const world = useGlobalSettingsStore().state?.experiments.theWorld;
  if (!runtime || !world || !enabled || !companion?.resume || !server || status !== "open") return null;

  return (target) => {
    if (runtime.servers.getActive() !== server || !server.isOpen() || !companion.enabled.get()) return;
    companion.resume?.({ connectionId: server.id, target });
  };
}
