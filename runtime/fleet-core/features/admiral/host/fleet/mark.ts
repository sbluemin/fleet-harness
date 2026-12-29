import type { AdmiralMachineRef } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { AdmiralFleetPort } from "../ports.js";
import { AdmiralRefusal } from "../refusal.js";

/** 제독이 읽는 머신 이름. */
export const machineLabel = ({ kind, name }: AdmiralMachineRef): string => `${kind.toUpperCase()} ${name}`;

/** 명단 한 줄에 붙이는, 그 사령관이 있는 머신. 머신을 두지 않은 함대에는 아무것도 붙지 않는다. */
export function machineMark(fleet: AdmiralFleetPort | undefined, machine: AdmiralMachineRef | undefined): { readonly machine?: string; readonly disconnected?: true } {
  if (!fleet?.machines().length) return {};
  if (!machine) return { machine: "local" };
  return { machine: machineLabel(machine), ...(fleet.isLive(machine.id) ? {} : { disconnected: true }) };
}

/** 보내지 않은 것이 확실할 때만 던진다. */
export function machineDisconnected(machine: AdmiralMachineRef, details: Readonly<Record<string, unknown>> = {}): AdmiralRefusal {
  return new AdmiralRefusal("machine_disconnected", {
    ...details, machine: machineLabel(machine),
    next: "Report the disconnect now. Request not sent. Existing work continues. Reports arrive on reconnect.",
  });
}
