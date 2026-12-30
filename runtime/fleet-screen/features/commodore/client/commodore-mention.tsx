import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { serverOfCommodore } from "./commodore-list.js";
import { messageCommodore, readCommodore } from "./commodore-state.js";

const TARGET_PREFIX = "commodore:";

/** 고른 사령관에게 보낸다 — 사령관 기록 서랍의 입력과 같은 경로(`commodore/message`)다. */
export async function messageCommodoreMention(targetId: string, text: string, server?: ServerStore | null): Promise<void> {
  const commodoreId = targetId.startsWith(TARGET_PREFIX) ? targetId.slice(TARGET_PREFIX.length) : "";
  const machine = server ?? serverOfCommodore(commodoreId);
  // 고른 뒤 보드가 내려갔을 수 있다 — 아는 만큼 먼저 거절한다. 권위는 서버의 거절이다.
  const view = readCommodore(commodoreId, machine).view;
  if (!view?.enabled || !view.boardReady) throw new Error("mention_target_gone");
  await messageCommodore(commodoreId, text, undefined, undefined, { server: machine });
}
