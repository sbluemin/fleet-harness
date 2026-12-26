import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { myTurnItems, type MyTurnItem, type MyTurnSource } from "../../../objectives/client/my-turn.js";
import { finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, readBoard, subscribeFinishedObjectivesStore, subscribeObjective } from "../../../objectives/client/objectives-state.js";
import { commodoreListLoaded, readCommodoreList, subscribeCommodoreList, useCommodoreList } from "../../../commodore/client/commodore-list.js";
import { openAsks, readCommodore, readCommodoreExperiment, subscribeCommodore } from "../../../commodore/client/commodore-state.js";
import { readTaskforces, subscribeTaskforces } from "../../../commodore/client/taskforce/state.js";

/** 제독 위임과 작전의 결정은 제독 대화와 작전 패널에서 처리한다. */
interface PausedDiscussion {
  readonly key: string;
  readonly at: number;
  readonly kind: "taskforce";
  readonly room: TaskforceSummary;
}
export type PersonDecision = MyTurnItem | PausedDiscussion;

export interface PersonDecisions {
  /** 기다린 순서. */
  readonly items: readonly PersonDecision[];
  /** 모든 사령관의 질문과 보드를 읽었는가 — 그전에 나타난 것은 새로 온 것이 아니다. */
  readonly loaded: boolean;
}

const NONE: PersonDecisions = { items: [], loaded: false };

function subscribe(listener: () => void): () => void {
  const offs = [subscribeCommodoreList(listener), subscribeCommodore(listener), subscribeObjective(listener), subscribeFinishedObjectivesStore(listener), subscribeTaskforces(listener)];
  return () => { for (const off of offs) off(); };
}

function sourceOf(item: PersonDecision): object {
  switch (item.kind) {
    case "ask": return item.ask;
    case "taskforce": return item.room;
    default: return item.objective;
  }
}

function readPersonDecisions(): PersonDecisions {
  const asking = readCommodoreExperiment().enabled;
  let loaded = commodoreListLoaded();
  const sources: MyTurnSource[] = [];
  const extra: PausedDiscussion[] = [];
  for (const { commodoreId } of readCommodoreList()) {
    const board = readBoard(commodoreId);
    const view = readCommodore(commodoreId).view;
    const finishedLoaded = finishedObjectivesLoaded(commodoreId);
    if (!board.loaded || !finishedLoaded || (asking && !view)) loaded = false;
    sources.push({
      commodoreId, active: view?.active, asks: asking ? openAsks(commodoreId) : [],
      objectives: board.objectives, finished: finishedLoaded ? finishedObjectives(commodoreId) : [],
    });
  }
  // 멈춘 토론의 마지막 원장 항목이 멈춤 자체다.
  for (const room of readTaskforces()) {
    if (room.chainPaused) extra.push({ key: `taskforce:${room.id}`, at: room.preview?.at ?? room.createdAt, kind: "taskforce", room });
  }
  return { items: myTurnItems(sources, extra), loaded };
}

/** 목록이 그대로면 같은 객체를 돌려준다 — 대화 글자가 흐를 때마다 다시 그리지 않는다. */
export function usePersonDecisions(): PersonDecisions {
  const commodores = useCommodoreList();
  useEffect(() => {
    for (const { commodoreId } of commodores) if (!finishedObjectivesLoaded(commodoreId)) loadFinishedObjectives(commodoreId);
  }, [commodores]);
  const cache = useRef(NONE);
  const read = useCallback(() => {
    const next = readPersonDecisions();
    const last = cache.current;
    const same = last.loaded === next.loaded && last.items.length === next.items.length
      && next.items.every((item, index) => item.key === last.items[index]!.key && sourceOf(item) === sourceOf(last.items[index]!));
    return same ? last : (cache.current = next);
  }, []);
  return useSyncExternalStore(subscribe, read, read);
}
