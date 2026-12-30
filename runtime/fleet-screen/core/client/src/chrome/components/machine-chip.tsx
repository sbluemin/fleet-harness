import type { CSSProperties } from "react";

import { MachineGlyph, unifiedMachineTone } from "../../../../../features/workbench/client/sidebar/machine-mark.js";
import { useFleetLead } from "../../runtime/fleet.js";
import { useShownMachineLabel } from "../../runtime/machine-label.js";
import type { ServerStore } from "../../runtime/server-store.js";
import "./machine-chip.css";

/** 이름 옆에 서는 머신. 머신이 하나면 서지 않고, 대표의 것은 `lead`를 줄 때만 적는다. */
export function MachineChip({ server, lead = false }: { readonly server: ServerStore | null; readonly lead?: boolean }) {
  const label = useShownMachineLabel(server);
  const home = useFleetLead();
  if (!server || !label || (server === home && !lead)) return null;
  return (
    <span className="machine-chip" title={label} style={server === home ? undefined : { "--mc": `var(--id-${unifiedMachineTone(server.connection.machineId ?? server.id)})` } as CSSProperties}>
      <MachineGlyph className="machine-chip-glyph" />
      <span className="machine-chip-label">{label}</span>
    </span>
  );
}
