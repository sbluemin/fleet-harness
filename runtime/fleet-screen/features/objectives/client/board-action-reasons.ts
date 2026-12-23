import type { Translate } from "@fleet-console/i18n";

import type { ObjectiveMessageKey } from "./i18n/index.js";

type T = Translate<ObjectiveMessageKey>;

const REASONS: Readonly<Record<string, ObjectiveMessageKey>> = {
  objective_busy: "objectives.band.reason.busy",
  slot_taken: "objectives.band.reason.taken",
  session_awaiting_input: "objectives.band.reason.awaiting",
  launch_failed: "objectives.band.reason.undelivered",
  claude_trust_required: "objectives.band.reason.trustRequired",
  launch_unavailable: "objectives.band.reason.unavailable",
  objective_done: "objectives.band.reason.done",
  criteria_pending: "objectives.band.reason.criteriaPending",
  criteria_not_planning: "objectives.band.reason.criteriaNotPlanning",
  followup_changed: "objectives.band.reason.followupChanged",
  followup_capacity: "objectives.band.reason.followupCapacity",
  too_many_followups: "objectives.band.reason.followupTooMany",
  followup_backlog: "objectives.band.reason.followupBacklog",
  steer_required: "objectives.band.reason.steerRequired",
  unknown_proposal: "objectives.band.reason.settled",
  unknown_followup: "objectives.band.reason.settled",
  followup_locked: "objectives.band.reason.settled",
  not_held: "objectives.band.reason.settled",
  decision_ended: "objectives.band.reason.settled",
  not_in_review: "objectives.band.reason.notInReview",
  not_awaiting_handoff: "objectives.band.reason.notAwaitingHandoff",
};

/** 메시지의 거절은 지휘관이 아니라 받는 이의 사정이다. */
const MESSAGE_REASONS: Readonly<Record<string, ObjectiveMessageKey>> = {
  session_awaiting_input: "objectives.band.reason.recipientAwaiting",
  unknown_member: "objectives.band.reason.recipientGone",
  unknown_objectiveRecord: "objectives.band.reason.recipientGone",
  session_not_found: "objectives.band.reason.recipientGone",
  // 세션 좌표가 남지 않은 휴면 세션 — 이어 붙일 세션이 없어 깨울 수 없다.
  capability_unavailable: "objectives.band.reason.recipientUnreachable",
  resume_unavailable: "objectives.band.reason.recipientUnreachable",
};

const codeOf = (error: unknown): string => (error instanceof Error ? error.message : "unknown");
const reasonText = (t: T, code: string): string => (REASONS[code] ? t(REASONS[code]!) : t("objectives.band.reason.other", { code }));

/** 거절 코드를 띠와 같은 사유 문구로 — 띠 밖의 표면(사령관 대화의 후속 후보 카드)도 같은 말을 쓴다. */
export const bandReason = (t: T, error: unknown): string => reasonText(t, codeOf(error));

/** 실패 코드를 사유 한 줄로 — 메시지의 거절은 받는 이의 사정이 먼저다. 입력창과 시작 화면이 같은 문구를 쓴다. */
export function bandFailure(t: T, error: unknown, options: { readonly message: boolean; readonly talk: boolean }): string {
  const code = codeOf(error);
  const reasonKey = options.message ? MESSAGE_REASONS[code] ?? REASONS[code] : REASONS[code];
  const reason = reasonKey ? t(reasonKey) : t("objectives.band.reason.other", { code });
  return t(options.talk ? "objectives.band.failed" : "objectives.band.failedAction", { reason });
}
