import { useMemo } from "react";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import type { UnifiedSidebarRef } from "@fleet-console/protocol/desktop/console-section";

import { useFleetTaskforces } from "../../../../../features/commodore/client/taskforce/fleet-taskforces.js";
import { useSidebarCommands } from "../../../../../features/workbench/client/sidebar/sidebar-commands.js";
import { readSidebarOrder, subscribeSidebar } from "../../../../../features/workbench/client/sidebar/sidebar-state.js";
import { resolveStoreMachineId, useUnifiedSidebar } from "../../../../../features/workbench/client/sidebar/unified-sidebar.js";
import { useFleetLead } from "../../runtime/fleet.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useEachMachine, useFleetCommodores } from "./mobile-fleet.js";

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
  readonly busy: boolean;
  readonly error: boolean;
  toggle(sectionId: string | null, collapsed: boolean): void;
}

const subscribeOrder = (listener: () => void, server: ServerStore): (() => void) => subscribeSidebar(listener, server);

function arrange(faces: readonly RosterFace[], order: readonly string[], layout: {
  readonly sections: readonly { readonly id: string; readonly name: string; readonly collapsed: boolean }[];
  readonly unsectionedCollapsed: boolean;
}, sectionOf: (id: string) => string | null): Pick<MobileRoster, "faces" | "sections"> {
  const rank = new Map<string, number>();
  for (const id of order) if (!rank.has(id)) rank.set(id, rank.size);
  const sorted = [...faces].sort((left, right) => (rank.get(left.id) ?? order.length) - (rank.get(right.id) ?? order.length));
  if (layout.sections.length === 0) return { faces: sorted, sections: [{ id: undefined, name: null, collapsed: false, faces: sorted }] };
  const sections: RosterSection[] = [
    ...layout.sections.map(({ id, name, collapsed }) => ({ id, name, collapsed, faces: sorted.filter((face) => sectionOf(face.id) === id) })),
    { id: null, name: null, collapsed: layout.unsectionedCollapsed, faces: sorted.filter((face) => sectionOf(face.id) === null) },
  ];
  return { faces: sections.flatMap((section) => section.faces), sections };
}

/** 통합 배치는 태스크포스에 머리말을 붙여 적는다. */
const plainId = ({ commodoreId }: UnifiedSidebarRef): string => commodoreId.replace(/^taskforce:/u, "");

/**
 * 사령관과 태스크포스의 목록. 함대에 하나인 데스크톱 사이드바 배치를 그대로 읽는다.
 * 그 배치는 대표가 같은 컴퓨터에만 내주므로, 멀리서 연 휴대폰은 대표의 순서와 섹션 뒤에 다른 머신의 순서를 잇는다.
 */
export function useMobileRoster(): MobileRoster {
  const commodores = useFleetCommodores();
  const taskforces = useFleetTaskforces();
  const unified = useUnifiedSidebar();
  const own = useSidebarCommands();
  const orders = useEachMachine(subscribeOrder, readSidebarOrder);
  const faces = useMemo((): readonly RosterFace[] => [
    ...commodores.map(({ server, item }): RosterFace => ({ kind: "commodore", id: item.commodoreId, server, commodore: item })),
    ...taskforces.map((taskforce): RosterFace => ({ kind: "taskforce", id: taskforce.id, taskforce })),
  ], [commodores, taskforces]);
  const { layout } = unified;
  const arranged = useMemo(() => {
    if (layout) {
      const membership = new Map(layout.membership.map((item) => [plainId(item), item.sectionId]));
      return arrange(faces, layout.order.map(plainId), layout, (id) => membership.get(id) ?? null);
    }
    return arrange(faces, orders.flatMap(({ value }) => value), own.layout, (id) => own.layout.membership[id] ?? null);
  }, [faces, layout, orders, own.layout]);
  return {
    ...arranged,
    busy: !layout && own.busy,
    error: !layout && own.error,
    toggle(sectionId, collapsed) {
      if (layout) unified.run({ op: "collapse", sectionId, collapsed });
      else void own.run({ op: "collapse", sectionId, collapsed });
    },
  };
}

export interface CommodoreSections {
  readonly sections: readonly { readonly id: string; readonly name: string }[];
  readonly current: string | null;
  readonly busy: boolean;
  readonly error: boolean;
  /** 옮겼으면 참이다. 대상 섹션의 맨 끝에 놓는다. */
  move(sectionId: string | null): Promise<boolean>;
}

/** 그 사령관을 옮길 수 있는 섹션. 섹션은 함대에 한 벌이다. */
export function useCommodoreSections(commodoreId: string, server: ServerStore | null): CommodoreSections {
  const lead = useFleetLead();
  const unified = useUnifiedSidebar();
  const own = useSidebarCommands();
  if (unified.layout && lead && server) {
    const { layout, run } = unified;
    const row = { consoleId: resolveStoreMachineId(server, lead.id), commodoreId };
    return {
      sections: layout.sections,
      current: layout.membership.find((item) => item.consoleId === row.consoleId && item.commodoreId === commodoreId)?.sectionId ?? null,
      busy: false,
      error: false,
      move: async (sectionId) => { run({ op: "move", row, sectionId }); return true; },
    };
  }
  return {
    // 통합 배치가 없으면 섹션은 대표의 사령관만 담는다.
    sections: server === lead ? own.layout.sections : [],
    current: own.layout.membership[commodoreId] ?? null,
    busy: own.busy,
    error: own.error,
    move: async (sectionId) => await own.run({ op: "move", rowId: commodoreId, sectionId }) !== null,
  };
}
