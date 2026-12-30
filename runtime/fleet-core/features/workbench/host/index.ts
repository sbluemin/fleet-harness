import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import { applyWorkbenchWrite, type WorkbenchWrite } from "@fleet-console/protocol/features/workbench/shared/conversation";
import { SIDEBAR_CHANNEL, type SidebarCommand, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import {
  applySidebarCommand, findSidebarRow, plainRowId, UNIFIED_SIDEBAR_HOME, UNIFIED_SIDEBAR_MAX_ROWS, type UnifiedSidebarLayout, type UnifiedSidebarRef,
} from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

import { mergeSidebarWrite } from "./sidebar-merge.js";
import { createWorkbenchStore, EMPTY_FLEET_SIDEBAR, keepOldSidebar, layoutOfOldSidebar, type WorkbenchData } from "./store.js";

export { createFleetSidebarHandlers, createWorkbenchRoutes, WORKBENCH_API_CATALOG, type FleetSidebarHandlers } from "./routes.js";

/** 왼쪽 목록에 서는 행의 주인(사령관 기능)이 답하는 것. 배치 자체는 모른다. */
export interface SidebarRows {
  /** 이 Console에 지금 있는 행 전부. 배치가 쓰는 이름(단체방은 `taskforce:<id>`)이고, 배치에 없는 행은 이 순서로 뒤에 붙는다. */
  ids(): readonly string[];
  /** 사령관이나 단체방의 id로, 이 행을 옮겨도 되는가. 안 되면 던진다. */
  assertWritable(id: string): void;
  /** 옛 화면이 순서를 다시 읽게 행의 주인의 사건으로도 알린다. */
  announceOrder(): void;
}

export class WorkbenchError extends Error {
  constructor(readonly code: "invalid_request") { super(code); }
}

export type Workbench = ReturnType<typeof createWorkbench>;

const isHome = (row: UnifiedSidebarRef): boolean => row.consoleId === UNIFIED_SIDEBAR_HOME;

/** 배치의 판. 내용이 같으면 같은 값이라 Console을 다시 켜도 이어진다. */
export const sidebarRevision = (layout: UnifiedSidebarLayout): string => createHash("sha256").update(JSON.stringify(layout)).digest("hex").slice(0, 16);

/**
 * 이 Console의 행을 지금 있는 것에 맞춘다. 배치에 없던 행은 뒤에 붙이고, 이름은 배치가 쓰는 것으로 바로잡는다. 다른 머신의 행은
 * 있는지 알 수 없으니 그대로 둔다. `missing`은 배치에 있는데 지금 찾지 못한 이 Console의 행을 남길지다.
 */
function settle(layout: UnifiedSidebarLayout, ids: readonly string[], missing: "keep" | "drop"): UnifiedSidebarLayout {
  const named = new Map(ids.map((id) => [plainRowId(id), id]));
  const own = <T extends UnifiedSidebarRef>(row: T): readonly T[] => {
    if (!isHome(row)) return [row];
    const commodoreId = named.get(plainRowId(row.commodoreId));
    return commodoreId ? [{ ...row, commodoreId }] : missing === "keep" ? [row] : [];
  };
  const order = layout.order.flatMap(own);
  const listed = new Set(order.filter(isHome).map((row) => row.commodoreId));
  const added = ids.filter((id) => !listed.has(id)).slice(0, Math.max(0, UNIFIED_SIDEBAR_MAX_ROWS - order.length));
  return { ...layout, seeded: true, order: [...order, ...added.map((commodoreId) => ({ consoleId: UNIFIED_SIDEBAR_HOME, commodoreId }))], membership: layout.membership.flatMap(own) };
}

/** Console의 화면 배치를 혼자 맡는다: 저장, 검증, 명령, 지워진 행과 목표의 뒷정리. */
export function createWorkbench(deps: {
  readonly file: () => string;
  /** 합치기 전 목록의 사본이 설 자리. */
  readonly oldSidebarFile: () => string;
  readonly events: Pick<EventPort, "publish">;
  readonly now?: () => number;
}) {
  const store = createWorkbenchStore(deps.file);
  const now = deps.now ?? Date.now;
  const changed = () => { deps.events.publish(SIDEBAR_CHANNEL, { op: "changed" }); };
  /** 배치 전체를 쓰는 옛 Desktop이 마지막으로 본 배치. 이 실행 동안만 안다. */
  let seenByOldDesktop: UnifiedSidebarLayout | null = null;

  /** 합치기 전의 목록이 남아 있으면 한 번 옮긴다. 사본을 남기지 못했으면 파일은 그대로 두고 다음에 다시 한다. */
  const load = (ids: readonly string[]): UnifiedSidebarLayout => {
    const { sidebar, fleetSidebar } = store.load();
    if (!sidebar) return fleetSidebar ?? EMPTY_FLEET_SIDEBAR;
    const merged = fleetSidebar ?? settle(layoutOfOldSidebar(sidebar), ids, "keep");
    try {
      store.update(({ sidebar: old, ...current }) => {
        if (old && [old.order, old.sections].some((list) => Array.isArray(list) && list.length > 0)) keepOldSidebar(old, deps.file(), deps.oldSidebarFile());
        return { ...current, fleetSidebar: merged };
      });
    } catch (error) { console.warn(`[workbench] old sidebar not merged yet: ${(error as NodeJS.ErrnoException).code ?? "failed"}`); }
    return merged;
  };
  const view = (ids: readonly string[]): UnifiedSidebarLayout => settle(load(ids), ids, "drop");
  const read = (rows: Pick<SidebarRows, "ids">): UnifiedSidebarLayout => view(rows.ids());
  /** 바뀐 것이 있을 때만 쓰고 알린다. */
  const change = (rows: Pick<SidebarRows, "ids">, next: (stored: UnifiedSidebarLayout) => UnifiedSidebarLayout | null): boolean => {
    const ids = rows.ids();
    const before = settle(load(ids), ids, "keep");
    const after = next(before);
    if (!after) throw new WorkbenchError("invalid_request");
    if (isDeepStrictEqual(after, before)) return false;
    store.update((current) => ({ ...current, fleetSidebar: after }));
    changed();
    return true;
  };
  const command = (value: SidebarCommand, rows: SidebarRows): { createdSectionId?: string } => {
    let createdSectionId: string | undefined;
    change(rows, (layout) => applySidebarCommand(layout, value, () => createdSectionId = randomUUID()));
    return createdSectionId ? { createdSectionId } : {};
  };
  const rowsOf = (value: SidebarCommand): readonly string[] =>
    value.op === "move" ? [value.rowId, ...(value.targetId ? [value.targetId] : [])] : value.op === "create" && value.rowId ? [value.rowId] : [];
  /**
   * 화면이 쓴 배치 전체를 받는다. 이 Console의 행은 이쪽이 더 잘 안다. 모르는 행은 받지 않고, 빠진 행은 있던 섹션에 둔다. 행을
   * 걷는 것은 지울 때(`forget`)뿐이라, 화면이나 이 Console이 잠깐 읽지 못한 행도 섹션을 잃지 않는다.
   */
  const adopt = (wrote: UnifiedSidebarLayout, stored: UnifiedSidebarLayout): UnifiedSidebarLayout => {
    const has = (rows: readonly UnifiedSidebarRef[], row: UnifiedSidebarRef) => rows.some((other) => isHome(other) && plainRowId(other.commodoreId) === plainRowId(row.commodoreId));
    const known = (row: UnifiedSidebarRef) => !isHome(row) || has(stored.order, row);
    const left = stored.order.filter((row) => isHome(row) && !has(wrote.order, row));
    const sections = new Set(wrote.sections.map((section) => section.id));
    return {
      v: 1, seeded: true, sections: wrote.sections, unsectionedCollapsed: wrote.unsectionedCollapsed,
      order: [...wrote.order.filter(known), ...left],
      membership: [...wrote.membership.filter(known), ...stored.membership.filter((row) => has(left, row) && sections.has(row.sectionId))],
    };
  };

  return {
    /** 배치 가운데 이 Console의 행. 옛 경로와 이 Console의 목록이 읽고, 행은 사령관이나 단체방의 id로만 적는다. */
    sidebar: {
      order: (ids: readonly string[]): readonly string[] => [...new Set([...view(ids).order.filter(isHome).map((row) => row.commodoreId), ...ids].map(plainRowId))],
      layout(ids: readonly string[]): SidebarLayout {
        const { sections, membership, unsectionedCollapsed } = view(ids);
        return { sections: [...sections], membership: Object.fromEntries(membership.filter(isHome).map((row) => [plainRowId(row.commodoreId), row.sectionId])), unsectionedCollapsed };
      },
      /** 이 Console의 행끼리만 자리를 바꾼다. 요청에 없는 행은 그 뒤에 만든 순서로 선다. */
      reorder(requested: readonly string[], rows: SidebarRows): void {
        const ids = rows.ids();
        const known = new Map(ids.map((id) => [plainRowId(id), id]));
        const queue = [...new Set([...requested.flatMap((id) => known.get(plainRowId(id)) ?? []), ...ids])];
        const moved = change(rows, (layout) => {
          const mine = new Set(ids);
          return { ...layout, order: layout.order.map((row) => isHome(row) && mine.has(row.commodoreId) ? { ...row, commodoreId: queue.shift()! } : row) };
        });
        if (moved) rows.announceOrder();
      },
      update(value: SidebarCommand, rows: SidebarRows): { createdSectionId?: string } {
        for (const id of rowsOf(value)) rows.assertWritable(id);
        return command(value, rows);
      },
    },
    fleetSidebar: {
      read,
      /** 어느 머신의 행이든 받는다. 이 Console의 행이면 그 주인에게도 묻는다. */
      run(value: SidebarCommand, rows: SidebarRows): { createdSectionId?: string } {
        const layout = read(rows);
        for (const id of rowsOf(value)) {
          const row = findSidebarRow(layout, id);
          if (!row) throw new WorkbenchError("invalid_request");
          if (isHome(row)) rows.assertWritable(plainRowId(row.commodoreId));
        }
        return command(value, rows);
      },
      /** 화면이 다른 머신의 행을 채우거나 걷은 배치. 읽은 뒤에 배치가 바뀌었으면 쓰지 않고 false다. */
      tidy(layout: UnifiedSidebarLayout, revision: string, rows: SidebarRows): boolean {
        if (sidebarRevision(read(rows)) !== revision) return false;
        change(rows, (stored) => adopt(layout, stored));
        return true;
      },
      readForOldDesktop: (rows: SidebarRows): UnifiedSidebarLayout => seenByOldDesktop = read(rows),
      writeFromOldDesktop(layout: UnifiedSidebarLayout, rows: SidebarRows): void {
        const base = seenByOldDesktop;
        change(rows, (stored) => adopt(base ? mergeSidebarWrite(base, layout, settle(stored, rows.ids(), "drop")) : layout, stored));
        seenByOldDesktop = layout;
      },
    },
    conversations: {
      read: () => store.load().conversations,
      write: (write: WorkbenchWrite): void => { store.update((current) => ({ ...current, conversations: applyWorkbenchWrite(current.conversations, write, now()) })); },
    },
    /** 지워진 사령관·단체방의 행과 지워진 목표의 배치를 걷는다. */
    forget(gone: { readonly rows?: readonly string[]; readonly objectives?: Iterable<string> }): void {
      const rows = new Set(gone.rows);
      const keys = new Set([...rows].map((id) => `session:commodore:commodore:${id}`));
      for (const id of gone.objectives ?? []) keys.add(`operation:${id}`);
      load([]);
      const left = (row: UnifiedSidebarRef): boolean => !isHome(row) || !rows.has(plainRowId(row.commodoreId));
      store.update((current) => {
        const { fleetSidebar } = current;
        const next: WorkbenchData = {
          ...current,
          ...(fleetSidebar ? { fleetSidebar: { ...fleetSidebar, order: fleetSidebar.order.filter(left), membership: fleetSidebar.membership.filter(left) } } : {}),
          conversations: Object.fromEntries(Object.entries(current.conversations).filter(([key]) => !keys.has(key))),
        };
        return isDeepStrictEqual(next, current) ? undefined : next;
      });
    },
  };
}
