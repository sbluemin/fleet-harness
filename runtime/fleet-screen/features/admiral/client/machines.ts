import { machineConnectionId } from "@fleet-console/protocol/remote/machines";
import type { AdmiralMachineRef, AdmiralStateView } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { findServer, getFleetLead, getFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { readAdmiralSnapshot } from "./admiral-state.js";

const NAMES = { ssh: "SSH", wsl: "WSL" } as const;

/** 사람이 읽는 머신 이름. 끊겨 있으면 그렇다고 붙인다. */
export function machineText(machine: AdmiralMachineRef | undefined, state: Pick<AdmiralStateView, "machines"> | null | undefined, ko: boolean): string | null {
  if (!machine) return null;
  const now = state?.machines?.find((row) => row.id === machine.id);
  const note = now?.state === "on" ? "" : now?.state === "outdated" ? (ko ? " · 업데이트 필요" : " · Update needed") : (ko ? " · 연결 끊김" : " · Disconnected");
  return `${NAMES[machine.kind]} ${machine.name}${note}`;
}

interface AdmiralTarget { readonly commodoreId?: string; readonly taskforceId?: string; readonly objectiveId?: string }

function machineOf({ commodoreId, taskforceId, objectiveId }: AdmiralTarget, state: AdmiralStateView): AdmiralMachineRef | undefined {
  if (taskforceId) return state.taskforces?.find((row) => row.taskforceId === taskforceId)?.machine;
  const owner = commodoreId ?? state.commodores.find((row) => row.objectives.some((item) => item.objectiveId === objectiveId))?.commodoreId
    ?? state.delegations.flatMap((row) => row.objectives ?? []).find((item) => item.objectiveId === objectiveId)?.commodoreId;
  return owner ? state.commodores.find((row) => row.commodoreId === owner)?.machine ?? state.delegations.find((row) => row.commodoreId === owner)?.machine : undefined;
}

/** 이 기기가 그 머신을 부르는 이름은 닿는 길마다 다르다. 데스크톱은 등록 번호로, 짝지은 기기는 대표 뒤의 머신으로 닿는다. */
export function serverOfAdmiralMachine(machine: AdmiralMachineRef): ServerStore | null {
  const lead = getFleetLead();
  return getFleetMachines().find(({ connection }) => connection.machineId === machine.id) ?? (lead && findServer(machineConnectionId(lead.id, machine.id)));
}

/** 이 기기에서 그 대상을 열 수 있는가. 함대에서 뺀 머신의 목표는 위임 기록에 남아 있어도 갈 길이 없다. */
export function canOpenHere(target: AdmiralTarget): boolean {
  const { state } = readAdmiralSnapshot();
  const machine = state && machineOf(target, state);
  return !machine || serverOfAdmiralMachine(machine) !== null;
}
