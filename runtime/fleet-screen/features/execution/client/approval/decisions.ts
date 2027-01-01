import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { answerableMachines, createFleetRows, subscribeMachineReach } from "../../../../core/client/src/integration/fleet-read.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { browserHandoffsOf, subscribeBrowserHandoffsOf, type BrowserHandoffItem } from "../../../browser/client/browser-surface.js";
import { myTurnItems, type MyTurnItem, type MyTurnSource } from "../../../objectives/client/my-turn.js";
import { finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectivesBatch, readBoard, subscribeFinishedObjectivesStore, subscribeObjective } from "../../../objectives/client/objectives-state.js";
import { commodoreListLoaded, readCommodoreList, subscribeCommodoreList } from "../../../commodore/client/commodore-list.js";
import { openAsks, readCommodore, readCommodoreExperiment, subscribeCommodore } from "../../../commodore/client/commodore-state.js";
import { readTaskforces, subscribeTaskforces } from "../../../commodore/client/taskforce/state.js";
import { onEveryMachine } from "../../../../core/client/src/runtime/fleet.js";
import { approvalItems, subscribeApprovals, type ApprovalItem } from "./store.js";

/** 제독 위임과 작전의 결정은 제독 대화와 작전 패널에서 처리한다. */
interface PausedDiscussion {
  readonly key: string;
  readonly at: number;
  readonly kind: "taskforce";
  readonly room: TaskforceSummary;
}
/** 답은 그 일이 있는 머신으로 보낸다. */
export type PersonDecision = (MyTurnItem | PausedDiscussion) & { readonly server: ServerStore };

export interface PersonDecisions {
  /** 함대의 모든 머신에서 기다린 순서. */
  readonly items: readonly PersonDecision[];
  /** 질문과 보드를 모두 읽은 머신. 그전에 나타난 것은 새로 온 것이 아니다. */
  readonly loaded: readonly ServerStore[];
}

const NONE: PersonDecisions = { items: [], loaded: [] };

/** 모든 머신의 컴퓨터 사용 요청과 설명 제안. */
export const fleetApprovals = createFleetRows<ApprovalItem>(subscribeApprovals, approvalItems, { machinesOf: answerableMachines });

/** 모든 머신에서 사람에게 넘어온 브라우저. */
export const fleetHandoffs = createFleetRows<BrowserHandoffItem>(
  (listener) => onEveryMachine((server) => subscribeBrowserHandoffsOf(server, listener)), browserHandoffsOf, { machinesOf: answerableMachines },
);

function subscribe(listener: () => void): () => void {
  const offs = [
    subscribeCommodoreList(listener), subscribeCommodore(listener), subscribeObjective(listener), subscribeFinishedObjectivesStore(listener),
    subscribeTaskforces(listener), subscribeMachineReach(listener),
  ];
  return () => { for (const off of offs) off(); };
}

function sourceOf(item: PersonDecision): object {
  switch (item.kind) {
    case "ask": return item.ask;
    case "taskforce": return item.room;
    default: return item.objective;
  }
}

function readMachineDecisions(server: ServerStore): { readonly items: readonly PersonDecision[]; readonly loaded: boolean } {
  const asking = readCommodoreExperiment(server).enabled;
  let loaded = commodoreListLoaded(server);
  const sources: MyTurnSource[] = [];
  for (const { commodoreId } of readCommodoreList(server)) {
    const board = readBoard(commodoreId, server);
    const view = readCommodore(commodoreId, server).view;
    const finishedLoaded = finishedObjectivesLoaded(commodoreId, server);
    if (!board.loaded || !finishedLoaded || (asking && !view)) loaded = false;
    sources.push({
      commodoreId, active: view?.active, asks: asking ? openAsks(commodoreId, server) : [],
      objectives: board.objectives, finished: finishedLoaded ? finishedObjectives(commodoreId, server) : [],
    });
  }
  // 멈춘 토론의 마지막 원장 항목이 멈춤 자체다.
  const paused = readTaskforces(server).flatMap((room): PausedDiscussion[] =>
    room.chainPaused ? [{ key: `taskforce:${room.id}`, at: room.preview?.at ?? room.createdAt, kind: "taskforce", room }] : []);
  return { items: myTurnItems(sources, paused).map((item) => ({ ...item, server })), loaded };
}

function readPersonDecisions(): PersonDecisions {
  const machines = answerableMachines().map((server) => ({ server, ...readMachineDecisions(server) }));
  return {
    items: machines.flatMap(({ items }) => items).sort((a, b) => a.at - b.at || a.key.localeCompare(b.key)),
    loaded: machines.flatMap(({ server, loaded }) => loaded ? [server] : []),
  };
}

const loadFinished = (server: ServerStore): void => {
  const unloaded = readCommodoreList(server)
    .map(({ commodoreId }) => commodoreId)
    .filter((commodoreId) => !finishedObjectivesLoaded(commodoreId, server));
  if (unloaded.length > 0) loadFinishedObjectivesBatch(unloaded, server);
};

/** 목록이 그대로면 같은 객체를 돌려준다 — 대화 글자가 흐를 때마다 다시 그리지 않는다. */
export function usePersonDecisions(): PersonDecisions {
  useEffect(() => onEveryMachine((server) => {
    loadFinished(server);
    return subscribeCommodoreList(() => loadFinished(server), server);
  }), []);
  const cache = useRef(NONE);
  const read = useCallback(() => {
    const next = readPersonDecisions();
    const last = cache.current;
    const same = last.loaded.length === next.loaded.length && last.loaded.every((server, index) => server === next.loaded[index])
      && last.items.length === next.items.length
      && next.items.every((item, index) => item.key === last.items[index]!.key && item.server === last.items[index]!.server && sourceOf(item) === sourceOf(last.items[index]!));
    return same ? last : (cache.current = next);
  }, []);
  return useSyncExternalStore(subscribe, read, read);
}
