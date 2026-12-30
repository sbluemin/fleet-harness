// Objective lifecycle actions issued from chrome: archive a card, or focus a resumed one.

import { ApiError, archiveObjective } from "../../../../features/execution/client/objective-records.js";
import { type ObjectiveArchiveReceipt } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import type { ServerStore } from "../runtime/server-store.js";
import { fetchObjectiveRecords } from "./api.js";
import { getServerConsoleState, hydrateServerObjectiveRecords, setServerConsoleState } from "./store.js";

// ─── archive ───────────────────────────────────────────────────────────────────

/** `server`는 그 목표가 사는 머신이다. 되돌리기도 여기로 보낸다. */
export type ArchiveOutcome = { readonly server: ServerStore | null } & (
  | { readonly ok: true; readonly receipt: ObjectiveArchiveReceipt }
  | { readonly ok: false; readonly error: string }
);

// 같은 Objective을 두 입구가 동시에 보관하려 할 때(두 번 누름, 캡션과 ⌘K) 요청을 하나로 모은다.
const archivingObjectiveIds = new Set<string>();

// 사람이 Objective을 치우는 단일 경로: Core 보관 → 화면 정리 → 재수화.
// 캔버스 캡션·사이드바 칩·우클릭 메뉴·트리아지·플러그인 본문의 onClose와 ⌘K가 이 함수를 공유한다.
// plugin.closeObjective은 부르지 않는다 — 그 훅은 세션과 첨부를 지우는 파괴적 정리였고, 보관의 실행 종료는
// 서버가 비파괴로 맡는다. 보관은 하위 Objective까지 함께 치우므로 receipt의 objectiveIds가 토스트의 개수다.
// 이미 진행 중인 같은 요청은 null을 돌려준다(호출자는 아무것도 하지 않는다).
export async function archiveObjectiveFromUi(objectiveId: string, server: ServerStore | null): Promise<ArchiveOutcome | null> {
  if (archivingObjectiveIds.has(objectiveId)) return null;
  archivingObjectiveIds.add(objectiveId);
  let outcome: ArchiveOutcome;
  try {
    outcome = { ok: true, server, receipt: await archiveObjective(objectiveId, undefined, server) };
  } catch (error) {
    outcome = { ok: false, server, error: error instanceof ApiError ? error.message : "archive_failed" };
  } finally {
    archivingObjectiveIds.delete(objectiveId);
  }
  const { activeObjectiveId } = getServerConsoleState(server);
  if (activeObjectiveId !== null && outcome.ok && outcome.receipt.objectiveIds.includes(activeObjectiveId)) {
    setServerConsoleState(server, { activeObjectiveId: null, activeObjectiveAcknowledged: true });
  }
  await fetchObjectiveRecords(null, undefined, server)
    .then((records) => { if (server) hydrateServerObjectiveRecords(server, records); })
    .catch(() => {});
  return outcome;
}

// ─── resume ────────────────────────────────────────────────────────────────────
