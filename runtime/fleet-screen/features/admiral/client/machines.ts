import { machineConnectionId } from "@fleet-console/protocol/remote/machines";
import type { AdmiralMachineRef, AdmiralStateView } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { getFleetLead } from "../../../core/client/src/runtime/fleet-lead.js";
import type { MachineJumpTarget } from "../../../core/client/src/runtime/machine-jump.js";
import { getActiveServer, getBoundActiveServerAccess, selectActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { requestServerJump } from "../../../core/client/src/runtime/server-navigation.js";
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

function machineOf({ commodoreId, taskforceId, objectiveId }: MachineJumpTarget, state: AdmiralStateView): { readonly machine: AdmiralMachineRef; readonly row: string } | null {
  if (taskforceId) {
    const machine = state.taskforces?.find((row) => row.taskforceId === taskforceId)?.machine;
    return machine ? { machine, row: `taskforce:${taskforceId}` } : null;
  }
  const owner = commodoreId ?? state.commodores.find((row) => row.objectives.some((item) => item.objectiveId === objectiveId))?.commodoreId
    ?? state.delegations.flatMap((row) => row.objectives ?? []).find((item) => item.objectiveId === objectiveId)?.commodoreId;
  const machine = owner ? state.commodores.find((row) => row.commodoreId === owner)?.machine ?? state.delegations.find((row) => row.commodoreId === owner)?.machine : undefined;
  return machine && owner ? { machine, row: owner } : null;
}

/** 이 기기가 그 머신을 부르는 이름은 닿는 길마다 다르다. 데스크톱은 등록 번호로, 짝지은 기기는 대표 뒤의 머신으로 닿는다. */
function serverOf(machine: AdmiralMachineRef): ServerStore | null {
  const lead = getFleetLead();
  return getBoundActiveServerAccess().all().find(({ id, connection }) =>
    connection.machineId === machine.id || (lead !== null && id === machineConnectionId(lead.id, machine.id))) ?? null;
}

/** 이 기기에서 그 대상을 열 수 있는가. 함대에서 뺀 머신의 목표는 위임 기록에 남아 있어도 갈 길이 없다. */
export function canOpenHere(target: MachineJumpTarget): boolean {
  const { state } = readAdmiralSnapshot();
  const found = state && machineOf(target, state);
  return !found || serverOf(found.machine) !== null;
}

/** `bindMachineJump`에 잇는다. `here`면 이미 그 머신을 보고 있어도 여기서 연다. 부르는 쪽의 길이 대표로 데려가는 자리에서 쓴다. */
export function jumpToAdmiralTarget(target: MachineJumpTarget, here = false): boolean {
  const { state } = readAdmiralSnapshot();
  const found = state && machineOf(target, state);
  if (!found) return false;
  const server = serverOf(found.machine);
  // 닿을 길을 모르면 막지 않는다. 대표를 보고 있을 때만, 거기 없는 대화를 빈 채로 열지 않게 여기서 멈춘다.
  if (!server) return getActiveServer() === getFleetLead();
  if (server === getActiveServer() && !here) return false;
  requestServerJump({ activeId: { get: () => getActiveServer()?.id ?? null }, select: (id) => { if (id === server.id) selectActiveServer(server); } }, server, { commodoreId: found.row, commanderId: target.objectiveId ?? null });
  return true;
}
