import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { bestPaletteMatch, type PaletteCommandMatch } from "../../../core/client/src/integration/palette-match.js";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";
import {
  finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, useObjectiveTheater,
  subscribeFinishedObjectivesStore,
} from "./board.js";
import { commodoreSectionLabel, useCommodoreList } from "./commodore-list.js";
import { useRoomCommodores } from "./taskforce/room-members.js";

const MAX_COMMODORES = 3;
const MAX_COMMANDERS = 2;

export interface ReferenceOwner {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly running: boolean;
  readonly aliases: readonly string[];
}

function ownerOf(row: ConsoleCommodoreSummary, fallback: string): ReferenceOwner {
  const theaters = row.theaters.map((theater) => theater.label);
  const label = commodoreSectionLabel(row, row.label || fallback);
  return {
    id: row.commodoreId, label,
    description: theaters.join(" · "),
    running: row.run.phase === "turn",
    aliases: [...new Set([row.label ?? "", ...theaters])].filter((name) => name && name !== label),
  };
}

function priority(objective: Objective): number {
  if (objective.done) return 2;
  return objective.commenced || objective.awaitingReview || objective.awaitingHandoff ? 0 : 1;
}

function orderedObjectives(currentId: string, live: readonly Objective[], finished: readonly Objective[]): Objective[] {
  const seen = new Set<string>();
  return [...live, ...finished].filter((objective) => {
    if (objective.commodoreId !== currentId || seen.has(objective.id)) return false;
    seen.add(objective.id);
    return !objective.removed;
  }).sort((left, right) => priority(left) - priority(right));
}

// 처음에는 일부만 보여도 검색할 때는 동명 항목까지 모두 찾는다.
function referenceSection<Source, T>(
  rows: readonly Source[],
  limit: number,
  query: string,
  item: (source: Source) => T,
  match: (row: T) => PaletteCommandMatch | null,
) {
  if (!query) return { abbreviated: rows.length > limit, hits: rows.slice(0, limit).map((source) => ({ row: item(source), match: null })) };
  const hits: { row: T; match: PaletteCommandMatch }[] = [];
  for (const source of rows) {
    const row = item(source);
    const result = match(row);
    if (result) hits.push({ row, match: result });
  }
  hits.sort((a, b) => b.match.exactTokens - a.match.exactTokens || b.match.score - a.match.score);
  return { abbreviated: false, hits };
}

/** 제독이 부를 수 있는 사령관 모두. 지휘관은 싣지 않는다. */
export function useMentionableCommodores(fallback: string, open: boolean): readonly ReferenceOwner[] {
  const rows = useCommodoreList();
  return useMemo(() => open ? rows.filter((row) => row.active).map((row) => ownerOf(row, fallback)) : [], [open, rows, fallback]);
}

export function useReferenceGroups(
  currentId: string,
  fallback: string,
  query: string | null,
  taskforce: boolean,
  allowedIds: readonly string[] | undefined,
) {
  const own = useCommodoreList();
  // 방의 성원은 다른 머신에도 산다.
  const members = useRoomCommodores(taskforce);
  const rows = taskforce ? members : own;
  // 목표 옆 대화도 같은 사령관에게 쓴다. 검색 중에도 다른 사령관의 보드는 읽지 않는다.
  const boardId = query !== null && !taskforce ? currentId : null;
  const { objectives } = useObjectiveTheater(boardId);
  const server = useOptionalActiveServerStore() ?? undefined;
  const readFinished = () => boardId ? finishedObjectives(boardId, server) : null;
  const finished = useSyncExternalStore(subscribeFinishedObjectivesStore, readFinished, readFinished);
  useEffect(() => {
    if (boardId && !finishedObjectivesLoaded(boardId, server)) loadFinishedObjectives(boardId, server);
  }, [boardId, server]);

  return useMemo(() => {
    const allowed = new Set(allowedIds);
    const peers = query === null ? [] : rows.filter((row) =>
      row.commodoreId !== currentId && (taskforce ? allowed.has(row.commodoreId) : row.active));
    const local = finished ? orderedObjectives(currentId, objectives, finished) : [];
    const search = query ?? "";
    const needle = search.toLocaleLowerCase();
    // 방에서는 부를 수 있는 성원을 모두 보인다.
    const commodores = referenceSection(peers, taskforce ? peers.length : MAX_COMMODORES, search, (row) => ownerOf(row, fallback), (owner) => {
      const aliases = owner.id.toLowerCase().includes(needle) ? [...owner.aliases, owner.id] : owner.aliases;
      return bestPaletteMatch({ label: owner.label, aliases }, search);
    });
    const commanders = referenceSection(local, MAX_COMMANDERS, search, (objective) => objective, (objective) => {
      const aliases = objective.id.toLowerCase().startsWith(needle) ? [objective.id] : [];
      return bestPaletteMatch({ label: objective.title, aliases }, search);
    });
    return { commodores, commanders };
  }, [rows, currentId, fallback, query, taskforce, allowedIds, objectives, finished]);
}
