import { useSyncExternalStore } from "react";
import type { CommodoreBoardClient, CommodoreBoardObjective, CommodoreBoardSnapshot, CommodoreInboxHold } from "../shared/commodore-board-client.js";
import type { ConversationConsultReply } from "../../execution/shared/conversation/types.js";
export { askObjectiveTitle } from "../../commodore/shared/contracts/client-helpers.js";
import { isObjectiveStarted, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { PERSON_HOLD_TARGETS, type ConsultationDeliveryState, type Objective, type ObjectivePersonHold } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { commanderMongleState, ObjectiveAvatar } from "./objective-avatar.js";
import { goToObjective } from "./fresh-conversation.js";
import { HandedFollowupCard } from "./handed-followups.js";
import { HandedInboxDetail, HandedInboxQuick } from "./handed-inbox.js";
import { extendObjective, findAnyObjective, findFinishedObjective, finishedObjectives, finishedObjectivesLoaded, loadFinishedObjectives, noteAlive, openObjectiveFromCluster, openObjectiveOnPhone, readBoard, revealObjective, subscribeFinishedObjectivesStore, subscribeObjective, useObjectiveSummaries } from "./objectives-state.js";

/** 지휘관이 돌고 있는 목표 — 개시했고, 끝나지 않았고, 사람의 검토·인계를 기다리지 않는다. */
export function isRunningObjective(objective: Objective): boolean {
  return !objective.removed && !objective.done && objective.commander.started && !objective.awaitingReview && !objective.awaitingHandoff;
}

const INBOX_KINDS = ["criteria", "review", "followup"] as const;

/** 사령관 대기함 한 줄에 싣는 넘김 — 지금 사람이 답할 것만, 대상 순서대로. */
export function inboxHoldsOf(objective: Objective): readonly CommodoreInboxHold[] {
  if (objective.removed) return [];
  return INBOX_KINDS.flatMap((kind) => {
    const hold = livePersonHold(objective, kind);
    return hold ? [{ kind, at: hold.at, reason: hold.reason }] : [];
  });
}

/** 사령관이 사람에게 넘겨 지금 사람이 답할 차례인 항목들 — 대상 순서(기준·검토·후속)대로. */
export function livePersonHolds(objective: Objective): readonly ObjectivePersonHold[] {
  if (objective.removed) return [];
  return PERSON_HOLD_TARGETS.flatMap((target) => livePersonHold(objective, target) ?? []);
}

/**
 * 사람이 답할 차례인 기준·검토·후속의 가장 이른 넘김 시각. 사람의 차례가 없으면 null.
 */
export function personTurnAt(objective: Objective): number | null {
  const holds = livePersonHolds(objective);
  return holds.length ? Math.min(...holds.map((hold) => hold.at)) : null;
}

/**
 * 사령관이 맡아 기다리는 목표 — 사람에게 넘기지 않은 대기 항목(개시 전·기준 제안·검토·후속)이 남았다.
 * 사람에게 넘긴 항목만 남은 목표는 사령관을 기다리지 않는다.
 */
export { isCommodoreWaiting } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { isCommodoreWaiting } from "@fleet-console/protocol/features/objectives/shared/board-state";


export {
  commodoreAliasOf,
  commodoreBoardOf,
  commodoreIds,
  commodoreLanguage,
  commodoreRevision,
  installCommodoreHost,
  isCommodoreConversationActive,
  openAsks,
  openCommodoreConversation,
  openCommodoreLog,
  openCommodoreMobile,
  readCommodore,
  subscribeCommodore,
  subscribeCommodoreConversationActive,
  useCommodoreBoard,
} from "./commodore-host.js";

/** 보드의 알림 전달 상태를 사람이 읽는 세 상태로 — 보내는 중은 아직 닿지 않았다. 작업 중인 지휘관에게도 바로 가므로 대기는 입력·권한 대기 같은 때뿐이다. */
function consultDelivery(state: ConsultationDeliveryState): NonNullable<ConversationConsultReply["delivery"]> {
  return state === "submitted" ? "delivered" : state === "uncertain" ? "uncertain" : "waiting";
}

const projected = new WeakMap<Objective, CommodoreBoardObjective>();
function project(objective: Objective): CommodoreBoardObjective {
  const hit = projected.get(objective); if (hit) return hit;
  const { id, commodoreId, theaterId, title, createdAt, done, removed, commenced, planning, stoppedAt, awaitingReview, awaitingHandoff, missions, addedBy, decisions } = objective;
  const brief = objective.note.trim() || undefined;
  const planRequest = objective.planRequest?.trim() || undefined;
  const actions = objective.actions?.map((action) => (
    action.proposal?.text
      ? { id: action.id, at: action.at, kind: action.kind, by: action.by, proposalText: action.proposal.text }
      : { id: action.id, at: action.at, kind: action.kind, by: action.by }
  ));
  const consults = objective.consultations.map(({ id: consultId, question, at, reply, delivery }) => ({ id: consultId, question, at,
    ...(reply ? { reply: { text: reply.kind === "advice" ? reply.text : null, at: reply.at, ...(delivery ? { delivery: consultDelivery(delivery) } : {}) } } : {}) }));
  const view: CommodoreBoardObjective = {
    executionMode: objective.executionMode,
    id, commodoreId, theaterId, title, createdAt, done, removed, ...(objective.archived ? { archived: true } : {}), commenced, started: isObjectiveStarted(objective), planning, stopped: stoppedAt !== null, awaitingReview, awaitingHandoff,
    inboxHolds: inboxHoldsOf(objective), missions, ...(objective.executionMode === "voyage" ? { criteria: objective.criteria } : {}), addedBy, ...(actions ? { actions } : {}), decisions, consults,
    ...(brief ? { brief } : {}), ...(planRequest ? { planRequest } : {}),
    running: isRunningObjective(objective), waiting: isCommodoreWaiting(objective),
  };
  projected.set(objective, view); return view;
}
const lists = new WeakMap<readonly Objective[], readonly CommodoreBoardObjective[]>();
function projectList(source: readonly Objective[]) { let hit = lists.get(source); if (!hit) { hit = source.map(project); lists.set(source, hit); } return hit; }
const snapshots = new WeakMap<ReturnType<typeof readBoard>, CommodoreBoardSnapshot>();
const NO_FINISHED: readonly CommodoreBoardObjective[] = [];
function ObjectiveMark({ commodoreId, objectiveId, size }: { readonly commodoreId: string; readonly objectiveId: string; readonly size: number }) {
  const server = useOptionalActiveServerStore() ?? undefined;
  const source = useSyncExternalStore(subscribeObjective, () => readBoard(commodoreId, server), () => readBoard(commodoreId, server));
  const readFinished = () => finishedObjectivesLoaded(commodoreId, server) ? finishedObjectives(commodoreId, server) : NO_FINISHED;
  useSyncExternalStore(subscribeFinishedObjectivesStore, readFinished, readFinished);
  const objectiveRecords = useObjectiveSummaries();
  const objective = source.objectives.find((candidate) => candidate.id === objectiveId) ?? finishedObjectives(commodoreId, server).find((candidate) => candidate.id === objectiveId);
  if (!objective) return null;
  const activity = objectiveRecords.find((objectiveRecord) => objectiveRecord.id === objectiveId)?.activity ?? "closed";
  return <ObjectiveAvatar objectiveId={objectiveId} role="commander" state={commanderMongleState(objective, activity === "background" ? "running" : activity)} size={size} />;
}
export const commodoreBoard: CommodoreBoardClient = {
  serverReached: noteAlive,
  read(commodoreId, server) { const source = readBoard(commodoreId, server); let hit = snapshots.get(source); if (!hit) { hit = { loaded: source.loaded, objectives: projectList(source.objectives) }; snapshots.set(source, hit); } return hit; },
  subscribe: subscribeObjective,
  finished: (commodoreId, server) => finishedObjectivesLoaded(commodoreId, server) ? projectList(finishedObjectives(commodoreId, server)) : NO_FINISHED,
  finishedLoaded: finishedObjectivesLoaded,
  loadFinished: loadFinishedObjectives,
  subscribeFinished: subscribeFinishedObjectivesStore,
  findFinished: (id, server) => {
    const known = findFinishedObjective(id, server) ?? findAnyObjective(id, server);
    return known?.archived ? project(known) : null;
  },
  openObjective: goToObjective,
  openObjectiveFromCluster,
  openObjectiveOnPhone,
  revealObjective,
  renderObjectiveAvatar: (commodoreId, objectiveId, size) => <ObjectiveMark commodoreId={commodoreId} objectiveId={objectiveId} size={size} />,
  renderHandedFollowup: (objectiveId, { language, open, onEnded }) => <HandedFollowupCard objectiveId={objectiveId} language={language} open={open} onEnded={onEnded} />,
  renderInboxDetail: (objectiveId, kind, { language, onEnded }) => <HandedInboxDetail objectiveId={objectiveId} kind={kind} language={language} onEnded={onEnded} />,
  renderInboxQuick: (objectiveId, kind, { language, onFailed }) => <HandedInboxQuick objectiveId={objectiveId} kind={kind} language={language} onFailed={onFailed} />,
  extend: extendObjective,
};
