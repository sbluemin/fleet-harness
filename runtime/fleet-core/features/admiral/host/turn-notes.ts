import { delegationHeadline, type AdmiralApproval, type AdmiralPlan, type AdmiralPlanOption, type AdmiralPlanShip, type AdmiralTask } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { ApprovalLedger, ApprovalReply } from "./approvals.js";
import type { AdmiralCommodoreRecord, AdmiralTaskforceRecord } from "./ports.js";
import type { StrandedShip } from "./store.js";
import { preview } from "./tool-pages.js";

/** 한 턴에만 싣는 참고 글. 해당하지 않는 턴의 토큰은 늘지 않는다. */

const shipRow = ({ id, ...ship }: AdmiralPlanShip) => ({ shipId: id, ...ship });
const shipName = ({ id, commodoreId, taskforceId, goal, wave }: AdmiralPlanShip) =>
  ({ shipId: id, ...(taskforceId ? { taskforceId } : { commodoreId }), goal, wave });

/** 모델이 읽는 입안. 일지와 시각은 싣지 않는다. */
export function planView({ name, aim, due, win, ships, aside, proposal, consults }: AdmiralPlan) {
  return {
    name, aim, ...(due ? { due } : {}), ...(win ? { win } : {}), ships: ships.map(shipRow), aside: aside.map(shipName),
    ...(proposal ? { options: proposal.options.map((option) => option.label) } : {}),
    ...(consults.length ? { consults: consults.map(({ commodoreId, question, status, approach, fallback, check }) => ({ commodoreId, question, status, approach, fallback, check })) } : {}),
  };
}

/** 편성을 바꾼 도구의 답. 방금 보낸 글을 되풀이하지 않고 배 번호와 자리만 돌려준다. */
export function planRoster({ ships, aside }: AdmiralPlan) {
  return { ships: ships.map(shipName), aside: aside.map(shipName) };
}

const PLAN_GUIDE = [
  "[Planning stage] Shape this operation by talking freely; no forms. The person launches by holding Launch (작전 개시). You cannot launch or delegate; never say it has launched.",
  "- Move the stage first: one admiral_plan call with all edits/options, then speak. Ships change via edits ({op:\"add\",...}); target by shipId or sole commodoreId (even added in the same call). Draft on the first message: short name, aim, and ships. One ship = one Commodore/TaskForce; goal = 1-line nameplate (<=80), items = work verbatim under Goal (<=500), personWords = exact final words (omit only if none), constraints = rules/verify-done, why = fit (not sent). Later wave only when it needs an earlier result; in Korean say 1진, 2진.",
  "- Apply every instruction: drop=remove (drop a ship already aside to erase it), hold=later/undecided, recall=restore, set=edit/reassign, undo=revert last move. Calling off the whole operation = admiral_plan {cancel:true}, never drops. Focusing on one thing drops the rest. Dates go in due; dates and reasons are not items.",
  "- If ambiguous across ships or meanings, change nothing; state what you understood and ask in one line.",
  "- When unsure, call admiral_ask_commodore: one short question across the deck (person sees both). Lead with the working path, then what settles it; never lead or end on doubt. Never state a guess as fact.",
  "- End with a question -> include 2-3 likely options (recommended first) with their edits. No question, no options.",
  "- Reply in 1-2 short sentences (~80 chars total) in the person's language, with an opinion. On reversals, name gain and cost. No cards, Markdown or roster recital.",
].join("\n");

/** 첫 편성에서만 싣는 명단. 명단을 부르는 왕복 한 번을 줄여 첫 장면이 빨리 선다. */
export function planCrewNote(commodores: readonly AdmiralCommodoreRecord[], taskforces: readonly AdmiralTaskforceRecord[]): string {
  return "Crew (commodoreId and taskforceId also take the exact label or name): " + JSON.stringify([
    ...commodores.map(({ commodoreId, label, description, theaters }) => ({ commodoreId, label, role: preview(description, 120), ...(theaters.length > 1 ? { theaters: theaters.map(({ theaterId, label: name }) => ({ theaterId, name })) } : {}) })),
    ...taskforces.map(({ taskforceId, name, topic, members }) => ({ taskforceId, name, topic: preview(topic, 80), members: members.map((member) => member.label) })),
  ].slice(0, 40));
}

/** 입안 무대의 턴. `taken`은 사람이 방금 눌러 이미 편성에 반영된 답이다. */
export function planTurnNote(plan: AdmiralPlan, taken?: AdmiralPlanOption): string {
  return [
    PLAN_GUIDE,
    "Plan now: " + JSON.stringify(planView(plan)),
    ...(taken ? ["The person picked this option and it is already applied; carry on from it: " + JSON.stringify(taken.label)] : []),
  ].join("\n");
}

/** 입안 중이지만 무대 밖에서 온 말. */
export function outsidePlanNote(plan: AdmiralPlan): string {
  return `An operation${plan.name ? ` "${plan.name}"` : ""} is being planned on the Console stage; here admiral_plan only reads it ({}) or, when the person calls off this plan, discards it ({cancel:true}). For other changes, ask them to continue there.`;
}

/** 개시했지만 아직 떠나지 않은 진. 말로 보내 달라고 할 때 새 위임으로 되풀이하지 않게 길을 함께 준다. */
export function wavesNote(tasks: readonly AdmiralTask[], nameOf: (ship: AdmiralPlanShip) => string | undefined): string {
  return "Waiting waves, already approved: " + JSON.stringify(tasks.slice(0, 8).map(({ id, title, upcoming }) => ({
    operationId: id, title, ships: (upcoming ?? []).map((ship) => ({ shipId: ship.id, to: nameOf(ship), goal: ship.goal, wave: ship.wave })),
  })))
    + '\nEach sails by itself once the wave before it is done. If the person asks to send one now, even while earlier work is unfinished: the whole next wave = admiral_manage_operation {"action":"advance","operationId"}; one ship = admiral_delegate {"operation":{"id"},"delegations":[{"shipId"}]}, adding only changed brief fields (goal/context/personWords/constraints) when editing the work. The earlier work stays open unless they drop it. Other work for the same Commodore needs separate:true.';
}

export const strandedRow = ({ ship, results }: StrandedShip) => ({
  delegationId: ship.id, to: ship.commodoreAlias, work: preview(delegationHeadline(ship.request, ship.fields), 120), stoppedFor: ship.attentionReason,
  reportedSince: results.map((row) => row.commodoreAlias),
});

/** 앞 진의 결과 없이 떠나 멈춘 배. 결과가 나온 뒤에만 싣는다. */
export function strandedNote(ships: readonly StrandedShip[]): string {
  return "Ships that stopped for lack of an earlier result which has since arrived: " + JSON.stringify(ships.slice(0, 8).map(strandedRow))
    + '\nThey do not resume by themselves. Only if the person agrees to pass the result on, call admiral_delegate {"delegations":[{"retryOf":"<delegationId>"}]} and nothing more: the same orders go out again with the result attached.';
}

/** 사람이 누른 답 하나만 싣는다. 원문은 도구가 원장에서 꺼낸다. */
export function approvalReplyNote({ approvalId, drop }: ApprovalReply, aliases: readonly string[]): string {
  return `Person ${drop ? "declined" : "approved"} for ${JSON.stringify(aliases)}. Call only admiral_delegate ${JSON.stringify(drop ? { approvalId, drop } : { approvalId })}, then briefly confirm the result by name.`;
}

/** 버튼을 누른 뒤 새 말이 왔다. 번복하지 않은 답만 처리한다. */
export function priorRepliesNote(replies: ReturnType<ApprovalLedger["forChat"]>): string {
  return replies.length ? "Person’s pending button decisions (drop=false approved, true declined): " + JSON.stringify(replies)
    + "\nCall admiral_delegate for each unless overridden below. Use only approvalId plus drop:true for refusals. Never send withdrawn work. Leave holds pending; clarify ambiguity. Briefly confirm by name." : "";
}

/** 사람의 승인을 기다리는 위임. */
export function approvalsNote(approvals: readonly AdmiralApproval[]): string {
  return "Awaiting the person's approval: " + JSON.stringify(approvals.map(({ id, title, items }) => ({ approvalId: id, title, to: items.map((item) => item.alias) })))
    + "\nOnly on clear consent here call admiral_delegate({approvalId}); add drop:true for refusal. Then briefly confirm by name. Wait on hesitation; clarify ambiguity.";
}
