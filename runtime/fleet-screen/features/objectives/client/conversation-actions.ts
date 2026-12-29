import type { GroupConversationActions, GroupWriteResult } from "../../execution/shared/conversation/types.js";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { objectiveBoardActions } from "./board-actions.js";
import { post as postCommodore } from "../../commodore/client/request.js";
import { commodoreLanguage } from "./board-commodore.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { messageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { objectivesApi, post } from "./objectives-state.js";

/**
 * 사람용 보드 라우트를 공유한다. 컴포넌트가 보드/세션 상태를 직접 고쳐 성공을 만들지 않는다.
 * 보드 동작(`board`)은 지금 상태의 제안 칩이다 — 칩은 이 목표 값으로 서고, 실행은 그때의 보드를 다시 읽는다.
 * 요청은 `server`(그 목표가 사는 머신)로만 간다. 누르는 사이 화면이 다른 머신으로 옮겨 가도 따라가지 않는다.
 */
export function objectiveConversationActions(objective: Objective, server: ServerStore | null = getActiveServer()): GroupConversationActions {
  const request = <T>(path: string, input: Record<string, unknown>, clientSendId?: string) => {
    const api = objectivesApi(server);
    if (!api) return Promise.reject(new Error("objectives_unavailable"));
    const body = { ...input, language: commodoreLanguage() ?? "en" };
    const delivery = clientSendId && messageDelivery(server, "group:" + objective.id);
    return delivery ? delivery.post<T>("/objectives" + path, body, clientSendId) : post<T>(api, path, body, clientSendId, server);
  };
  return {
    commodoreId: objective.commodoreId,
    async send(target, text, attachmentIds, clientSendId, contextReferences) {
      const refsPayload = contextReferences && contextReferences.length > 0 ? { contextReferences } : {};
      if (target.kind === "commodore") {
        // 그 목표를 소유한 사령관에게 보낸다 — 사령관 라우트(`/commodore/message`)이고 목표 라우트 밑이 아니다. Theater 에서 주인을 찾지 않는다.
        const api = objectivesApi(server);
        if (!api) throw new Error("objectives_unavailable");
        const wireRefs = contextReferences?.length
          ? contextReferences.map(({ kind, id }) => ({ kind, id }))
          : [];
        const cleanBody = text.split(CONVERSATION_REFERENCE_MARK).join("").trim();
        const markedText = wireRefs.length
          ? `${cleanBody ? `${cleanBody}\n` : ""}${wireRefs.map(() => CONVERSATION_REFERENCE_MARK).join(" ")}`
          : cleanBody;
        const body = {
          commodoreId: objective.commodoreId,
          objectiveId: objective.id,
          text: markedText,
          ...(attachmentIds?.length ? { attachmentIds } : {}),
          ...(wireRefs.length ? { references: wireRefs } : {}),
          language: commodoreLanguage() ?? "en",
        };
        const delivery = clientSendId && messageDelivery(server, "group:" + objective.id);
        if (delivery) await delivery.post("/commodore/message", body, clientSendId);
        else await postCommodore(api, "/commodore/message", body);
        return { targets: [{ targetId: `commodore:${objective.commodoreId}`, outcome: "sent" }] };
      }
      if (target.kind === "all") return request<GroupWriteResult>("/conversation/broadcast", { objectiveId: objective.id, text, ...refsPayload }, clientSendId);
      const memberId = target.kind === "member" ? target.objectiveId : null;
      const attached = attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : {};
      const result = await request<{ notified: boolean | null; humanId?: string }>("/commander/message", { objectiveId: objective.id, memberId, text, ...attached, ...refsPayload }, clientSendId);
      return {
        targets: [{ targetId: memberId ?? objective.id, outcome: "sent" }],
        ...(result.humanId ? { humanId: result.humanId } : {}),
        ...(result.notified !== null ? { commanderNotified: result.notified } : {}),
      };
    },
    async stopAll() {
      const result = await request<{ targets: readonly { objectiveId: string; outcome: "interrupted" | "skipped" | "failed"; reason?: string }[] }>("/commander/stop", { objectiveId: objective.id });
      return { targets: result.targets.map((target) => ({ targetId: target.objectiveId, outcome: target.outcome === "interrupted" ? "stopped" as const : target.outcome, ...(target.reason ? { reason: target.reason } : {}) })) };
    },
    board: objectiveBoardActions(objective),
    commanderLaunch: {
      ...(objective.commander.model ? { model: objective.commander.model } : {}),
      ...(objective.commander.effort ? { effort: objective.commander.effort } : {}),
      async patch(launch) {
        await request("/objective/patch", { objectiveId: objective.id, patch: { launch } });
      },
    },
  };
}
