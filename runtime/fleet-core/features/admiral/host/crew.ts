import { machineMark } from "./fleet/mark.js";
import type { AdmiralCommodorePort } from "./ports.js";
import { AdmiralRefusal } from "./refusal.js";

/** 거절에 싣는 이름의 수. 더 있으면 몇이 남았는지만 알린다. */
const MAX_CREW_NAMES = 20;

type CrewKind = "commodore" | "taskforce";

/**
 * 모델이 번호나 이름으로 가리킨 상대를 번호로 바꾼다. 긴 번호를 옮기다 틀려도 이름으로 빠져나올 수 있다.
 * 비슷한 번호를 짐작하지 않고, 이름은 앞뒤 공백만 빼고 정확히 같을 때만 받는다. 저장하는 것은 언제나 번호다.
 */
export function createCrew(port: Pick<AdmiralCommodorePort, "listCommodores" | "listTaskforces" | "fleet">) {
  const find = (kind: CrewKind, given: string): string => {
    const crew = kind === "commodore"
      ? port.listCommodores().map(({ commodoreId, label, plainLabel, machine }) => ({ id: commodoreId, name: label.trim(), plain: plainLabel?.trim(), machine }))
      : (port.listTaskforces?.() ?? []).map(({ taskforceId, name, plainName, machine }) => ({ id: taskforceId, name: name.trim(), plain: plainName?.trim(), machine }));
    const ref = given.trim();
    const exact = crew.find((row) => row.id === ref);
    if (exact) return exact.id;
    const key = `${kind}Id`;
    const named = crew.filter((row) => row.name === ref || row.plain === ref);
    if (named.length === 1) return named[0]!.id;
    if (named.length) {
      throw new AdmiralRefusal(`ambiguous_${kind}`, {
        [key]: given, matches: named.slice(0, MAX_CREW_NAMES).map(({ id, name, machine }) => ({ [key]: id, name, ...machineMark(port.fleet, machine) })),
        ...(named.some((row) => row.machine) ? { next: "Use the matching ID. If unclear, ask which machine." } : {}),
      });
    }
    const rest = crew.length - MAX_CREW_NAMES;
    throw new AdmiralRefusal(`unknown_${kind}`, {
      [key]: given, names: crew.slice(0, MAX_CREW_NAMES).map((row) => row.name), ...(rest > 0 ? { more: rest } : {}),
      next: `${key} also takes one of these names exactly.`,
    });
  };
  return {
    commodore: (given: string) => find("commodore", given),
    taskforce: (given: string) => find("taskforce", given),
    /** 적힌 자리만 바꾼다. */
    target<T extends { readonly commodoreId?: string | undefined; readonly taskforceId?: string | undefined }>(row: T): T {
      return {
        ...row,
        ...(row.commodoreId !== undefined ? { commodoreId: find("commodore", row.commodoreId) } : {}),
        ...(row.taskforceId !== undefined ? { taskforceId: find("taskforce", row.taskforceId) } : {}),
      };
    },
  };
}

export type Crew = ReturnType<typeof createCrew>;
