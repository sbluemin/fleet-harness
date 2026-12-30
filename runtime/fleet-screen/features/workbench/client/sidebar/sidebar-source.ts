import {
  FLEET_SIDEBAR_PATH, isUnifiedSidebarLayout, layoutOfPlacement, plainRowId, taskforceRowId, UNIFIED_SIDEBAR_COMMANDS_QUERY, UNIFIED_SIDEBAR_PATH,
  type UnifiedSidebarLayout,
} from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { SIDEBAR_API_PATH, type SidebarCommand, type SidebarResponse } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { drainResponse } from "../../../../connection/response-body.js";
import { readCommodoreList, replaceCommodoreList } from "../../../commodore/client/commodore-list.js";
import { adoptSidebar, readSidebarLayout, readSidebarOrder } from "./sidebar-state.js";

/**
 * 함대의 배치를 읽고 쓰는 자리. 어느 경로로 말하는지와 옛 Core로 물러나는 길은 여기에만 있다.
 *
 * - `commands`: 이 컴퓨터의 홈이면 `UNIFIED_SIDEBAR_PATH`, 아니면 `FLEET_SIDEBAR_PATH`. 바꾸는 것을 하나씩 보낸다.
 * - `layouts`: 배치 전체만 받는 옛 홈(1.390.0까지). 여기서 적용해 통째로 쓴다.
 * - `own`: 함대의 배치를 주지 않는 옛 Core. 대표가 사령관 목록과 함께 주는 자기 배치를 쓰고, 다른 머신의 행은 뒤에 선다.
 */
export type SidebarVoice = "commands" | "layouts" | "own";

export interface SidebarReading {
  /** 옛 홈이 아직 배치를 만들지 않았으면 null이다. */
  readonly layout: UnifiedSidebarLayout | null;
  readonly revision?: string;
  readonly createdSectionId?: string;
}

export type SidebarSource = ReturnType<typeof createSidebarSource>;

export function createSidebarSource(lead: ServerStore) {
  /** 정리는 다른 머신의 명부를 아는 이 컴퓨터의 화면만 한다. */
  const computer = lead.kind === "home";
  const path = computer ? UNIFIED_SIDEBAR_PATH : FLEET_SIDEBAR_PATH;
  let voice: SidebarVoice = "own";

  const readingOf = (body: unknown): SidebarReading | null => {
    if (!body || typeof body !== "object") return null;
    const { layout, revision, createdSectionId } = body as Record<string, unknown>;
    const made = typeof createdSectionId === "string" ? { createdSectionId } : {};
    if (!computer) {
      const placed = layoutOfPlacement(body);
      return placed && { layout: placed, ...made };
    }
    if (layout !== null && !isUnifiedSidebarLayout(layout)) return null;
    return { layout, ...(typeof revision === "string" ? { revision } : {}), ...made };
  };
  const post = async (target: string, body: unknown): Promise<{ readonly status: number; readonly body: unknown }> => {
    const response = await lead.request(target, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) as unknown };
  };
  const taken = ({ status, body }: { readonly status: number; readonly body: unknown }): SidebarReading => {
    const reading = status === 200 ? readingOf(body) : null;
    if (!reading) throw new Error("sidebar_refused");
    return reading;
  };
  /** 옛 홈은 쓴 것을 돌려주지 않는다. */
  const writeWhole = async (layout: UnifiedSidebarLayout): Promise<SidebarReading> => {
    const { status } = await post(path, { layout });
    if (status !== 200) throw new Error("sidebar_refused");
    return { layout };
  };

  return {
    computer,
    voice: (): SidebarVoice => voice,
    /** 대표가 사령관 목록과 함께 준 자기 배치. 함대의 배치를 읽기 전에도 이것으로 그린다. */
    own(): UnifiedSidebarLayout {
      const { membership, ...layout } = readSidebarLayout(lead);
      const order = readSidebarOrder(lead);
      const commodores = new Set(readCommodoreList(lead).map((row) => row.commodoreId));
      // 이 응답은 단체방도 id로만 적는다.
      const named = (id: string): string => commodores.has(id) ? id : taskforceRowId(id);
      return layoutOfPlacement({
        ...layout, v: 1, order: order.map(named),
        membership: Object.fromEntries(order.flatMap((id) => membership[id] ? [[named(id), membership[id]]] : [])),
      }) ?? EMPTY;
    },
    /** 함대의 배치. 옛 Core면 null이고, 그때는 `own()`이 배치다. */
    async read(): Promise<SidebarReading | null> {
      const response = await lead.request(computer ? `${path}${UNIFIED_SIDEBAR_COMMANDS_QUERY}` : path, { method: "GET" });
      if (!response.ok && response.status !== 404) { drainResponse(response); throw new Error("sidebar_unreadable"); }
      const reading = response.ok ? readingOf(await response.json().catch(() => null)) : (drainResponse(response), null);
      voice = !reading ? "own" : computer && reading.revision === undefined ? "layouts" : "commands";
      return reading;
    },
    /** 거절되면 던진다. `applied`는 이 화면이 먼저 적용해 본 배치다. */
    async send(command: SidebarCommand, applied: UnifiedSidebarLayout): Promise<SidebarReading | null> {
      if (voice === "commands") return taken(await post(path, { command }));
      if (voice === "layouts") return writeWhole(applied);
      const { status, body } = await post(SIDEBAR_API_PATH, plainCommand(command));
      if (status !== 200) throw new Error("sidebar_refused");
      const answer = body as SidebarResponse;
      replaceCommodoreList(answer.commodores, lead);
      adoptSidebar({ layout: answer.sidebarLayout, order: answer.order }, lead);
      return null;
    },
    /** 다른 머신의 행을 채우거나 걷은 배치 전체를 쓴다. 그사이 배치가 바뀌었으면 쓰이지 않고 지금 배치가 온다. */
    async tidy(layout: UnifiedSidebarLayout, revision: string | undefined): Promise<SidebarReading> {
      if (voice === "layouts") return writeWhole(layout);
      const answer = await post(path, { layout, revision });
      return taken(answer.status === 409 ? { ...answer, status: 200 } : answer);
    },
  };
}

const EMPTY: UnifiedSidebarLayout = { v: 1, seeded: true, sections: [], membership: [], order: [], unsectionedCollapsed: false };

function plainCommand(command: SidebarCommand): SidebarCommand {
  if (command.op === "move") return { ...command, rowId: plainRowId(command.rowId), ...(command.targetId ? { targetId: plainRowId(command.targetId) } : {}) };
  return command.op === "create" && command.rowId ? { ...command, rowId: plainRowId(command.rowId) } : command;
}
