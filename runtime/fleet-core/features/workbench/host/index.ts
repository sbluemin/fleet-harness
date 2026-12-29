import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import { applyWorkbenchWrite, type WorkbenchWrite } from "@fleet-console/protocol/features/workbench/shared/conversation";
import { MAX_SIDEBAR_SECTIONS, SIDEBAR_CHANNEL, type SidebarCommand, type SidebarLayout } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import type { UnifiedSidebarLayout } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

import { createWorkbenchStore, type WorkbenchData } from "./store.js";

export { createFleetSidebarHandler, createWorkbenchRoutes, WORKBENCH_API_CATALOG } from "./routes.js";

/** 왼쪽 목록에 서는 행의 주인(사령관 기능)이 답하는 것. 배치 자체는 모른다. */
export interface SidebarRows {
  /** 지금 있는 행 전부. 저장된 순서에 없는 행은 이 순서로 뒤에 붙는다. */
  ids(): readonly string[];
  /** 이 행을 옮겨도 되는가. 안 되면 던진다. */
  assertWritable(id: string): void;
  /** 순서가 바뀐 것을 행의 주인이 알렸으면 true. 아니면 workbench가 자기 사건으로 알린다. */
  announceOrder(): boolean;
}

export class WorkbenchError extends Error {
  constructor(readonly code: "invalid_request") { super(code); }
}

export type Workbench = ReturnType<typeof createWorkbench>;

/** Console의 화면 배치를 혼자 맡는다: 저장, 검증, 명령, 지워진 행과 목표의 뒷정리. */
export function createWorkbench(deps: { readonly file: () => string; readonly events: Pick<EventPort, "publish">; readonly now?: () => number }) {
  const store = createWorkbenchStore(deps.file);
  const now = deps.now ?? Date.now;
  const changed = () => { deps.events.publish(SIDEBAR_CHANNEL, { op: "changed" }); };
  const saveSidebar = (sidebar: Partial<WorkbenchData["sidebar"]>) => { store.update((current) => ({ ...current, sidebar: { ...current.sidebar, ...sidebar } })); };

  /** 저장된 순서대로, 저장에 없는 행은 뒤에. 모르는 id는 읽을 때 버리고 파일에는 남긴다. */
  const order = (ids: readonly string[]): readonly string[] => {
    const known = new Set(ids);
    return [...new Set([...store.load().sidebar.order.filter((id) => known.has(id)), ...ids])];
  };
  const layout = (ids: readonly string[]): SidebarLayout => {
    const known = new Set(ids);
    const { sections, membership, unsectionedCollapsed } = store.load().sidebar;
    return { sections, membership: Object.fromEntries(Object.entries(membership).filter(([id]) => known.has(id))), unsectionedCollapsed };
  };

  return {
    sidebar: {
      order, layout,
      reorder(requested: readonly string[], rows: SidebarRows): void {
        const known = new Set(rows.ids());
        const next = [...new Set(requested.filter((id) => known.has(id)))];
        if (isDeepStrictEqual(next, store.load().sidebar.order)) return;
        saveSidebar({ order: next });
        if (!rows.announceOrder()) changed();
      },
      update(command: SidebarCommand, rows: SidebarRows): { createdSectionId?: string } {
        const ids = rows.ids();
        const before = layout(ids);
        const previousOrder = order(ids);
        const next = applySidebarCommand(before, previousOrder, command, rows.assertWritable);
        if (!isDeepStrictEqual(next.layout, before) || next.order && !isDeepStrictEqual(next.order, previousOrder)) {
          saveSidebar({ ...next.layout, ...(next.order ? { order: next.order } : {}) });
          changed();
        }
        return next.createdSectionId ? { createdSectionId: next.createdSectionId } : {};
      },
    },
    fleetSidebar: {
      read: (): UnifiedSidebarLayout | null => store.load().fleetSidebar ?? null,
      save: (fleetSidebar: UnifiedSidebarLayout): void => { store.update((current) => ({ ...current, fleetSidebar })); },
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
      store.update((current) => {
        const next: WorkbenchData = {
          ...current,
          sidebar: {
            ...current.sidebar,
            order: current.sidebar.order.filter((id) => !rows.has(id)),
            membership: Object.fromEntries(Object.entries(current.sidebar.membership).filter(([id]) => !rows.has(id))),
          },
          conversations: Object.fromEntries(Object.entries(current.conversations).filter(([key]) => !keys.has(key))),
        };
        return isDeepStrictEqual(next, current) ? undefined : next;
      });
    },
  };
}

function applySidebarCommand(before: SidebarLayout, currentOrder: readonly string[], command: SidebarCommand, assertWritable: (id: string) => void): {
  readonly layout: SidebarLayout; readonly order?: readonly string[]; readonly createdSectionId?: string;
} {
  let sections = [...before.sections];
  const membership = { ...before.membership };
  let unsectionedCollapsed = before.unsectionedCollapsed;
  let order: string[] | undefined;
  let createdSectionId: string | undefined;
  const requireSection = (id: string) => {
    const index = sections.findIndex((section) => section.id === id);
    if (index === -1) throw new WorkbenchError("invalid_request");
    return index;
  };
  if (command.op === "create") {
    if (sections.length >= MAX_SIDEBAR_SECTIONS) throw new WorkbenchError("invalid_request");
    const index = command.afterId ? requireSection(command.afterId) + 1 : 0;
    if (command.rowId) assertWritable(command.rowId);
    createdSectionId = randomUUID();
    sections.splice(index, 0, { id: createdSectionId, name: command.name, collapsed: false });
    if (command.rowId) membership[command.rowId] = createdSectionId;
  } else if (command.op === "collapse" && command.sectionId === null) {
    unsectionedCollapsed = command.collapsed;
  } else if (command.op === "move") {
    assertWritable(command.rowId);
    if (command.sectionId !== null) requireSection(command.sectionId);
    if (command.targetId) {
      assertWritable(command.targetId);
      if ((membership[command.targetId] ?? null) !== command.sectionId) throw new WorkbenchError("invalid_request");
    }
    if (command.sectionId === null) delete membership[command.rowId];
    else membership[command.rowId] = command.sectionId;
    if (command.targetId !== command.rowId) {
      order = currentOrder.filter((id) => id !== command.rowId);
      const last = order.filter((id) => (membership[id] ?? null) === command.sectionId).at(-1);
      const anchor = command.targetId ?? last;
      const index = anchor ? order.indexOf(anchor) + (command.targetId ? Number(command.after === true) : 1) : order.length;
      order.splice(index, 0, command.rowId);
    }
  } else {
    const index = requireSection(command.sectionId!);
    if (command.op === "rename") sections[index] = { ...sections[index]!, name: command.name };
    else if (command.op === "collapse") sections[index] = { ...sections[index]!, collapsed: command.collapsed };
    else if (command.op === "reorder") {
      const next = index + (command.direction === "up" ? -1 : 1);
      if (next >= 0 && next < sections.length) [sections[index], sections[next]] = [sections[next]!, sections[index]!];
    } else if (command.op === "delete") {
      sections = sections.filter((section) => section.id !== command.sectionId);
      for (const [id, sectionId] of Object.entries(membership)) if (sectionId === command.sectionId) delete membership[id];
    }
  }
  return { layout: { sections, membership, unsectionedCollapsed }, ...(order ? { order } : {}), ...(createdSectionId ? { createdSectionId } : {}) };
}
