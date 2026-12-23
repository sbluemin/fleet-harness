import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { isTaskVisibleByDefault, type AdmiralApproval, type AdmiralTask } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { TaskforceSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { collectAdmiralAskItems, type AdmiralAskItem } from "../../../admiral/client/admiral-decision-dock.js";
import { readAdmiralSnapshot, subscribeAdmiral } from "../../../admiral/client/admiral-state.js";
import type { CommodoreBoardObjective, CommodoreInboxHold, CommodoreInboxKind } from "../../../objectives/shared/commodore-board-client.js";
import { finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, readTheater, subscribeFinishedObjectivesStore, subscribeObjective } from "../../../commodore/client/board.js";
import { commodoreListLoaded, readCommodoreList, subscribeCommodoreList, useCommodoreList } from "../../../commodore/client/commodore-list.js";
import { openAsks, readCommodore, readCommodoreExperiment, subscribeCommodore } from "../../../commodore/client/commodore-state.js";
import { readTaskforces, subscribeTaskforces } from "../../../commodore/client/taskforce/state.js";

/**
 * 사람의 결정을 기다리는 것 — 사령관의 질문과 사람에게 넘긴 기준·검토·후속, 제독의 위임 승인과 멈춘 다음 진, 한도에서 멈춘 토론.
 * 목록과 대기 수가 모두 이 하나를 센다.
 *
 * 사령관 입력창의 대기함(`useCommodoreDecisionDock`)과 같은 원천(`openAsks`·보드의 `inboxHolds`)을 그때그때 읽을 뿐 따로 저장하지
 * 않는다. 제독이 맡긴 일의 질문은 서버가 사령관 상태에 싣지 않으므로 제독 상태의 위임에서 읽는다. 그래서 어디서 답하거나 돌려주거나 거두든 여기서도 함께 사라진다.
 */
interface DecisionBase {
  readonly key: string;
  /** 묻는 사령관. 제독과 태스크포스의 결정에는 없다. */
  readonly commodoreId?: string;
  readonly at: number;
}
export type PersonDecision = DecisionBase & (
  | { readonly kind: "ask"; readonly commodoreId: string; readonly ask: CommodoreAsk }
  | { readonly kind: "admiral-ask"; readonly commodoreId: string; readonly item: AdmiralAskItem }
  | { readonly kind: "launch"; readonly approval: AdmiralApproval }
  | { readonly kind: "wave"; readonly task: AdmiralTask }
  | { readonly kind: "taskforce"; readonly room: TaskforceSummary }
  | { readonly kind: CommodoreInboxKind; readonly commodoreId: string; readonly hold: CommodoreInboxHold; readonly objective: CommodoreBoardObjective }
);

export interface PersonDecisions {
  /** 기다린 순서. */
  readonly items: readonly PersonDecision[];
  /** 모든 사령관의 질문과 보드를 읽었는가 — 그전에 나타난 것은 새로 온 것이 아니다. */
  readonly loaded: boolean;
}

const NONE: PersonDecisions = { items: [], loaded: false };

function subscribe(listener: () => void): () => void {
  const offs = [subscribeCommodoreList(listener), subscribeCommodore(listener), subscribeObjective(listener), subscribeFinishedObjectivesStore(listener), subscribeAdmiral(listener), subscribeTaskforces(listener)];
  return () => { for (const off of offs) off(); };
}

function sourceOf(item: PersonDecision): object {
  switch (item.kind) {
    case "ask": return item.ask;
    case "admiral-ask": return item.item.delegation;
    case "launch": return item.approval;
    case "wave": return item.task;
    case "taskforce": return item.room;
    default: return item.objective;
  }
}

function readPersonDecisions(): PersonDecisions {
  const asking = readCommodoreExperiment().enabled;
  const admiral = readAdmiralSnapshot();
  let loaded = commodoreListLoaded() && admiral.loaded;
  const items: PersonDecision[] = [];
  for (const { commodoreId } of readCommodoreList()) {
    const board = readTheater(commodoreId);
    if (!board.loaded || !finishedObjectivesLoaded(commodoreId) || (asking && !readCommodore(commodoreId).view)) loaded = false;
    if (asking) for (const ask of openAsks(commodoreId)) items.push({ key: `ask:${ask.id}`, commodoreId, at: ask.at, kind: "ask", ask });
    // 완료해 보관한 목표에도 사람이 고를 후속이 남는다. 두 목록에 걸친 목표는 현재 보드를 우선한다.
    const live = new Set(board.objectives.map((objective) => objective.id));
    for (const objective of [...board.objectives, ...finishedObjectives(commodoreId).filter((entry) => !live.has(entry.id))]) {
      for (const hold of objective.inboxHolds) {
        items.push({ key: `${objective.id}:${hold.kind}`, commodoreId, at: hold.at, kind: hold.kind, hold, objective });
      }
    }
  }
  // 태스크포스 질문은 사령관 상태에도 있을 수 있다 — 그쪽 하나만 남긴다. 제독 상태에는 물은 시각이 없어 맡긴 시각을 쓴다.
  const asked = new Set(items.map((item) => item.key));
  for (const item of collectAdmiralAskItems(admiral.state?.delegations ?? [])) {
    const key = `ask:${item.ask.id}`;
    if (asked.has(key)) continue;
    asked.add(key);
    items.push({ key, commodoreId: item.ask.commodoreId ?? item.delegation.commodoreId, at: item.delegation.createdAt, kind: "admiral-ask", item });
  }
  for (const approval of admiral.state?.approvals ?? []) items.push({ key: `launch:${approval.id}`, at: approval.at, kind: "launch", approval });
  for (const task of admiral.state?.tasks ?? []) {
    if (task.hold && isTaskVisibleByDefault(task, Date.now())) items.push({ key: `wave:${task.id}`, at: task.hold.at, kind: "wave", task });
  }
  // 멈춘 토론의 마지막 원장 항목이 멈춤 자체다.
  for (const room of readTaskforces()) {
    if (room.chainPaused) items.push({ key: `taskforce:${room.id}`, at: room.preview?.at ?? room.createdAt, kind: "taskforce", room });
  }
  items.sort((a, b) => a.at - b.at);
  return { items, loaded };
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
