import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { bestPaletteMatch, type PaletteCommandMatch } from "../../../core/client/src/integration/palette-match.js";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";
import {
  finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, readTheater,
  subscribeFinishedObjectivesStore, subscribeObjective,
} from "./board.js";
import { commodoreSectionLabel, useCommodoreList } from "./commodore-list.js";

const MAX_COMMODORES = 3;
const MAX_COMMANDERS = 2;

export interface ReferenceOwner {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly running: boolean;
  readonly aliases: readonly string[];
}

interface ReferenceGroup {
  readonly owner: ReferenceOwner;
  readonly match: PaletteCommandMatch | null;
  readonly children: { objective: Objective; match: PaletteCommandMatch | null }[];
}

function ownerOf(id: string, row: ConsoleCommodoreSummary | undefined, fallback: string): ReferenceOwner {
  const theaters = row?.theaters.map((theater) => theater.label) ?? [];
  const label = row ? commodoreSectionLabel(row, row.label || fallback) : fallback;
  return {
    id, label,
    description: theaters.join(" · "),
    running: row?.run.phase === "turn",
    aliases: [...new Set([row?.label ?? "", ...theaters])].filter((name) => name && name !== label),
  };
}

function subscribeBoards(listener: () => void) {
  const offLive = subscribeObjective(listener);
  const offFinished = subscribeFinishedObjectivesStore(listener);
  return () => { offLive(); offFinished(); };
}

interface Board {
  readonly owner: ReferenceOwner;
  readonly live: readonly Objective[];
  readonly finished: readonly Objective[];
}

// 한 사령관의 스냅샷만 구독하면 뒤늦게 도착한 동료의 보드나 완료 목록이 검색에 반영되지 않는다.
function boardReader(owners: readonly ReferenceOwner[]) {
  let snapshot: Board[] = [];
  return () => {
    if (snapshot.length !== owners.length || snapshot.some(({ owner, live, finished }) =>
      live !== readTheater(owner.id).objectives || finished !== finishedObjectives(owner.id))) {
      snapshot = owners.map((owner) => ({ owner, live: readTheater(owner.id).objectives, finished: finishedObjectives(owner.id) }));
    }
    return snapshot;
  };
}

function priority(objective: Objective): number {
  if (objective.done) return 2;
  return objective.commenced || objective.awaitingReview || objective.awaitingHandoff ? 0 : 1;
}

function orderedObjectives({ owner, live, finished }: Board): Objective[] {
  const seen = new Set<string>();
  return [...live, ...finished].filter((objective) => {
    if (objective.commodoreId !== owner.id || seen.has(objective.id)) return false;
    seen.add(objective.id);
    return !objective.removed;
  }).sort((left, right) => priority(left) - priority(right));
}

function searchGroups(boards: readonly Board[], query: string): ReferenceGroup[] {
  const needle = query.toLocaleLowerCase();
  const hits: { group: ReferenceGroup; objective?: Objective; match: PaletteCommandMatch }[] = [];
  for (const board of boards) {
    const { owner } = board;
    const aliases = owner.id.toLowerCase().includes(needle) ? [...owner.aliases, owner.id] : owner.aliases;
    const match = bestPaletteMatch({ label: owner.label, aliases }, query);
    const group: ReferenceGroup = { owner, match, children: [] };
    if (match) hits.push({ group, match });
    for (const objective of orderedObjectives(board)) {
      const aliases = objective.id.toLowerCase().startsWith(needle) ? [objective.id] : [];
      const childMatch = bestPaletteMatch({ label: objective.title, aliases }, query);
      if (childMatch) hits.push({ group, objective, match: childMatch });
    }
  }

  // 가장 잘 맞은 행이 소속 묶음의 순서를 정한다. 동명 지휘관도 모두 찾을 수 있게 검색 결과는 자르지 않는다.
  hits.sort((a, b) => b.match.exactTokens - a.match.exactTokens || b.match.score - a.match.score);
  const groups = new Set<ReferenceGroup>();
  for (const { group, objective, match } of hits) {
    groups.add(group);
    if (objective) group.children.push({ objective, match });
  }
  return [...groups];
}

/** 제독이 부를 수 있는 사령관 모두. 지휘관은 싣지 않는다. */
export function useMentionableCommodores(fallback: string, open: boolean): readonly ReferenceOwner[] {
  const rows = useCommodoreList();
  return useMemo(() => open ? rows.filter((row) => row.active).map((row) => ownerOf(row.commodoreId, row, fallback)) : [], [open, rows, fallback]);
}

export function useReferenceGroups(
  currentId: string,
  fallback: string,
  query: string | null,
  taskforce: boolean,
  allowedIds: readonly string[] | undefined,
): { readonly groups: readonly ReferenceGroup[]; readonly abbreviated: boolean } {
  const rows = useCommodoreList();
  const searching = !!query;
  const open = query !== null;
  const { owners, hiddenOwners } = useMemo(() => {
    if (!open) return { owners: [], hiddenOwners: false };
    const allowed = new Set(allowedIds);
    const peers = rows.filter((row) => row.commodoreId !== currentId && (taskforce ? allowed.has(row.commodoreId) : row.active));
    const list = taskforce ? [] : [ownerOf(currentId, rows.find((row) => row.commodoreId === currentId), fallback)];
    for (const row of peers) {
      if (!searching && list.length >= MAX_COMMODORES) return { owners: list, hiddenOwners: true };
      list.push(ownerOf(row.commodoreId, row, fallback));
    }
    return { owners: list, hiddenOwners: false };
  }, [open, searching, rows, taskforce, allowedIds, currentId, fallback]);

  const read = useMemo(() => boardReader(taskforce ? [] : owners), [owners, taskforce]);
  const boards = useSyncExternalStore(subscribeBoards, read, read);
  useEffect(() => {
    if (taskforce) return;
    for (const owner of owners) {
      if (!finishedObjectivesLoaded(owner.id)) loadFinishedObjectives(owner.id);
    }
  }, [owners, taskforce]);

  return useMemo(() => {
    const sources = taskforce ? owners.map((owner) => ({ owner, live: [], finished: [] })) : boards;
    if (query) return { groups: searchGroups(sources, query), abbreviated: false };
    let abbreviated = hiddenOwners;
    const groups = sources.map((board) => {
      const objectives = orderedObjectives(board);
      if (objectives.length > MAX_COMMANDERS) abbreviated = true;
      return {
        owner: board.owner,
        match: null,
        children: objectives.slice(0, MAX_COMMANDERS).map((objective) => ({ objective, match: null })),
      };
    });
    return { groups, abbreviated };
  }, [owners, hiddenOwners, boards, query, taskforce]);
}
