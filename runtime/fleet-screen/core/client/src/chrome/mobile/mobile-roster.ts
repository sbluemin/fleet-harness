import { useMemo } from "react";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { plainRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

import { useFleetTaskforces } from "../../../../../features/commodore/client/taskforce/fleet-taskforces.js";
import { useFleetSidebar } from "../../../../../features/workbench/client/sidebar/unified-sidebar.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useFleetCommodores } from "./mobile-fleet.js";

export type RosterFace =
  | { readonly kind: "commodore"; readonly id: string; readonly server: ServerStore; readonly commodore: ConsoleCommodoreSummary }
  | { readonly kind: "taskforce"; readonly id: string; readonly taskforce: TaskforceSummary };

export interface RosterSection {
  /** `null`은 「섹션 없음」이고, 섹션이 하나도 없으면 `undefined` 하나만 선다. */
  readonly id: string | null | undefined;
  readonly name: string | null;
  readonly collapsed: boolean;
  readonly faces: readonly RosterFace[];
}

export interface MobileRoster {
  /** 데스크톱 사이드바와 같은 순서의 사령관과 태스크포스. */
  readonly faces: readonly RosterFace[];
  readonly sections: readonly RosterSection[];
  /** 마지막에 바꾼 것이 거절되었다. */
  readonly error: boolean;
  toggle(sectionId: string | null, collapsed: boolean): void;
}

/** 사령관과 태스크포스의 목록. 데스크톱 사이드바와 같은 배치를 읽고, 배치에 아직 없는 줄은 「섹션 없음」의 끝에 선다. */
export function useMobileRoster(): MobileRoster {
  const commodores = useFleetCommodores();
  const taskforces = useFleetTaskforces();
  const { placement, error, run } = useFleetSidebar();
  const arranged = useMemo((): Pick<MobileRoster, "faces" | "sections"> => {
    const rank = new Map(placement.order.map((id, index) => [plainRowId(id), index]));
    const membership = new Map(Object.entries(placement.membership).map(([id, sectionId]) => [plainRowId(id), sectionId]));
    const at = (face: RosterFace): number => rank.get(face.id) ?? rank.size;
    const faces = [
      ...commodores.map(({ server, item }): RosterFace => ({ kind: "commodore", id: item.commodoreId, server, commodore: item })),
      ...taskforces.map((taskforce): RosterFace => ({ kind: "taskforce", id: taskforce.id, taskforce })),
    ].sort((left, right) => at(left) - at(right));
    if (placement.sections.length === 0) return { faces, sections: [{ id: undefined, name: null, collapsed: false, faces }] };
    const inside = (id: string | null) => faces.filter((face) => (membership.get(face.id) ?? null) === id);
    const sections: RosterSection[] = [
      ...placement.sections.map(({ id, name, collapsed }) => ({ id, name, collapsed, faces: inside(id) })),
      { id: null, name: null, collapsed: placement.unsectionedCollapsed, faces: inside(null) },
    ];
    return { faces: sections.flatMap((section) => section.faces), sections };
  }, [commodores, taskforces, placement]);
  return { ...arranged, error, toggle: (sectionId, collapsed) => { void run({ op: "collapse", sectionId, collapsed }); } };
}

export interface CommodoreSections {
  readonly sections: readonly { readonly id: string; readonly name: string }[];
  readonly current: string | null;
  /** 대상 섹션의 맨 끝에 놓는다. 거절되면 목록이 알리고 제자리로 돌아온다. */
  move(sectionId: string | null): void;
}

/** 그 사령관을 옮길 수 있는 섹션. 섹션은 함대에 한 벌이다. */
export function useCommodoreSections(commodoreId: string): CommodoreSections {
  const { placement, run } = useFleetSidebar();
  return {
    sections: placement.sections,
    current: placement.membership[commodoreId] ?? null,
    move: (sectionId) => { void run({ op: "move", rowId: commodoreId, sectionId }); },
  };
}
