import { useMemo } from "react";
import type { AdmiralMachineRef, AdmiralStateView } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { EffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { commodoreAvatarKey, mongleBase } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

import { machineText } from "../machines.js";
import { useCommodoreEffectiveHats } from "../../../the-world/client/world-store.js";
import { resolveMongleLook, useAvatarBook } from "../../../commodore/client/avatars/avatar-events.js";

export interface PlanCrew {
  readonly id: string;
  readonly kind: "commodore" | "taskforce";
  readonly name: string;
  /** 부를 때 보이는 소개. */
  readonly role: string;
  readonly base: number;
  readonly tone: IdentityTone;
  readonly hat: EffectiveCommodoreHat | null;
}

export interface PlanCrewBook {
  readonly list: readonly PlanCrew[];
  /** 사라진 사령관의 배도 이름 없이 서 있게 한다. */
  of(id: string): PlanCrew;
}

/** 입안에 부를 수 있는 사령관과 태스크포스. 모습은 콘솔이 쓰는 아바타 그대로다. */
export function usePlanCrew(state: Pick<AdmiralStateView, "commodores" | "taskforces" | "machines" | "language"> | null): PlanCrewBook {
  const book = useAvatarBook();
  const commodores = state?.commodores;
  const taskforces = state?.taskforces;
  const machines = state?.machines;
  const language = state?.language;
  const ids = useMemo(() => (commodores ?? []).map(({ commodoreId }) => commodoreId), [commodores]);
  const hats = useCommodoreEffectiveHats(ids);
  return useMemo(() => {
    const look = (key: string) => {
      const { base, tone } = resolveMongleLook(book, key);
      return { base, tone: tone ?? mongleBase(base).tone };
    };
    const machineRole = (machine: AdmiralMachineRef | undefined): string => machine ? `${machineText(machine, { machines }, language === "ko")} · ` : "";
    const list: PlanCrew[] = [
      ...(commodores ?? []).map((row): PlanCrew => ({
        id: row.commodoreId,
        kind: "commodore",
        name: row.machine ? row.label : row.alias || row.label,
        role: machineRole(row.machine) + (row.description?.split(/\n/u, 1)[0]?.replace(/^[#\s]+/u, "") || row.theaters.map(({ label }) => label).join(", ")),
        ...look(commodoreAvatarKey(row.commodoreId)),
        hat: hats[row.commodoreId] ?? null,
      })),
      ...(taskforces ?? []).map((row): PlanCrew => {
        const lead = row.members[0]?.commodoreId;
        return {
          id: row.taskforceId,
          kind: "taskforce",
          name: row.name,
          role: machineRole(row.machine) + row.members.map(({ label }) => label).join(", "),
          ...look(lead ? commodoreAvatarKey(lead) : `theater:taskforce:${row.taskforceId}`),
          hat: null,
        };
      }),
    ];
    const byId = new Map(list.map((crew) => [crew.id, crew] as const));
    return {
      list,
      of: (id) => byId.get(id) ?? { id, kind: "commodore", name: "?", role: "", base: 1, tone: mongleBase(1).tone, hat: null },
    };
  }, [book, commodores, hats, language, machines, taskforces]);
}
