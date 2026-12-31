import type { CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { AdmiralDelegation } from "@fleet-console/protocol/features/admiral/shared/contracts";

import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { readAdmiralSettled, subscribeAdmiral } from "../../admiral/client/admiral-state.js";
import { openAsks, readCommodore, subscribeCommodore } from "../../commodore/client/commodore-state.js";
import type { MyTurnSource } from "./my-turn.js";
import { finishedObjectives, readBoard, subscribeFinishedObjectivesStore, subscribeObjective } from "./objectives-state.js";

const NO_ASKS: readonly CommodoreAsk[] = [];
let admiralAsks: { readonly source: readonly AdmiralDelegation[] | undefined; readonly byOwner: ReadonlyMap<string, readonly CommodoreAsk[]> } = { source: undefined, byOwner: new Map() };

/** 제독이 맡긴 일에서 나와 사람의 답을 기다리는 질문. 위임 목록이 그대로면 같은 배열을 돌려준다. */
function admiralOpenAsks(commodoreId: string): readonly CommodoreAsk[] {
  const source = readAdmiralSettled().state?.delegations;
  if (source !== admiralAsks.source) {
    const byOwner = new Map<string, CommodoreAsk[]>();
    for (const delegation of source ?? []) {
      for (const ask of delegation.openAsks ?? []) {
        const list = byOwner.get(delegation.commodoreId) ?? [];
        list.push({
          id: ask.id,
          at: delegation.updatedAt ?? delegation.createdAt ?? 0,
          reason: ask.reason,
          objectiveId: ask.objectiveId,
          admiralDelegationId: delegation.id,
          questions: ask.questions,
        } as CommodoreAsk);
        byOwner.set(delegation.commodoreId, list);
      }
    }
    admiralAsks = { source, byOwner };
  }
  return admiralAsks.byOwner.get(commodoreId) ?? NO_ASKS;
}

/** 폰의 「내 차례」 원천. 홈·도구의 건수와 확인 필요 화면이 이 하나를 읽어 같은 수를 말한다. */
export function readTurnSource(commodoreId: string, server: ServerStore | null): MyTurnSource {
  const view = readCommodore(commodoreId, server).view;
  // 사령관이 이미 아는 질문은 사령관의 상태가 맞다. 답한 질문이 위임 목록에 잠시 남아도 다시 세지 않는다.
  const known = new Set((view?.state.asks ?? []).map((ask) => ask.id));
  const handed = admiralOpenAsks(commodoreId).filter((ask) => !known.has(ask.id));
  const asks = openAsks(commodoreId, server);
  return {
    commodoreId,
    active: view?.active,
    asks: handed.length > 0 ? [...asks, ...handed] : asks,
    objectives: readBoard(commodoreId, server).objectives,
    finished: finishedObjectives(commodoreId, server),
  };
}

export function subscribeTurnSource(listener: () => void): () => void {
  const offs = [subscribeObjective(listener), subscribeFinishedObjectivesStore(listener), subscribeCommodore(listener), subscribeAdmiral(listener)];
  return () => { for (const off of offs) off(); };
}
