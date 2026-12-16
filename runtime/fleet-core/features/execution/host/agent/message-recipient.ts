import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { readAgentSession } from "./provider-session.js";

/**
 * 이름은 서버에서만 해석한다. 반환값은 Console Objective 좌표이며 CLI 신원은 밖으로 나가지 않는다.
 * Fleet은 CLI 세션 좌표를 기록하지 않으므로 `uds:` 주소(CLI 세션 등록)로는 대상을 정하지 않는다 — 세션 이름만 푼다.
 */
export function createMessageRecipientResolver(options: {
  readonly objectiveRecords: () => readonly ObjectiveRecord[];
}): (to: string) => Promise<string | undefined> {
  return async (to) => {
    if (to.startsWith("uds:")) return undefined;
    const matches = options.objectiveRecords().filter((objectiveRecord) => readAgentSession(objectiveRecord)?.sessionName === to);
    return matches.length === 1 ? matches[0]!.id : undefined;
  };
}
