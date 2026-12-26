import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { ComposerContextReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { ObjectivesFeatureDeps } from "./deps.js";

import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { BriefAttachmentInput } from "./attachments.js";
import type { LaunchOptions, LaunchService } from "./launch.js";
import { ObjectiveStoreError, type ObjectiveStore } from "./store.js";
import type { MemberLaunch, MemberPatchInput, MissionAddInput, MissionPatchInput, VoyageCriteriaChange, VoyageCriterionInput, Objective, ObjectiveEditKind, ObjectivePersonHold, ObjectiveReviewer, PatchObjectiveInput, PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";

type Ref = { readonly objectiveId: string; readonly language?: "en" | "ko" };
type ContextRef = Ref & Pick<LaunchOptions, "context" | "commander" | "signal">;
type MissionRef = Ref & { readonly missionId: string };
export interface CompleteAction extends Ref {
  readonly undone?: boolean;
  readonly batchId?: string;
  readonly followups?: readonly { readonly id: string; readonly rev: number }[];
}

/** 화면과 보드 도구의 바깥 루프. 행위자는 호출 경계에서 정하고 입력 JSON에서는 받지 않는다. */
export function createObjectiveActions(ctx: ObjectivesFeatureDeps, store: ObjectiveStore, launch: LaunchService, actor: ObjectiveReviewer) {
  const objective = (value: Objective) => ({ objective: value });
  const options = (body: ContextRef): LaunchOptions => ({
    actor, language: body.language, context: body.context,
    ...(body.commander ? { commander: body.commander } : {}),
    ...(body.signal ? { signal: body.signal } : {}),
  });
  const unlessBusy = <A extends Ref, R>(run: (body: A) => R) => (body: A): R => {
    if (launch.busy(body.objectiveId)) throw new ObjectiveStoreError("objective_busy");
    return run(body);
  };
  const steerable = <A extends Ref, R>(allowed: (body: A) => boolean, run: (body: A) => R) => (body: A): R => {
    if (launch.busy(body.objectiveId) && !allowed(body)) throw new ObjectiveStoreError("objective_busy");
    return run(body);
  };
  // 저장소의 읽기/쓰기 응답은 매번 새 투영이다. 기록 시각·결정 요청·실행 좌표가 아닌 보드 내용으로 비교한다.
  const boardContent = (value: Objective | null) => value && ({
    title: value.title, note: value.note, attachments: value.attachments, criteria: value.criteria,
    members: value.members.map(({ id, role, brief, launch }) => ({ id, role, brief, launch })),
    // memberBy 는 누가 정한 배정인지다 — 다시 계획할 때 남길 임무를 가르므로 같은 담당의 재지정도 보드 변경이다.
    missions: value.missions.map(({ id, text, done, prerequisites, why, member, memberBy, unplaced }) => ({ id, text, done, prerequisites, why, member, memberBy, unplaced })),
  });
  const edited = async (objectiveId: string, kinds: readonly ObjectiveEditKind[], run: () => Promise<Objective> | Objective) => {
    const before = boardContent(store.find(objectiveId));
    const next = await run();
    return objective(kinds.length && !isDeepStrictEqual(before, boardContent(next)) ? store.setEdited(next.id, kinds, actor) : next);
  };
  const markEdited = (id: string, kinds: readonly ObjectiveEditKind[]) => store.setEdited(id, kinds, actor);
  const notStarted = (objectiveId: string, missionId: string) => {
    const mission = store.find(objectiveId)?.missions.find((entry) => entry.id === missionId);
    return !!mission && !mission.done;
  };
  const only = (patch: object, keys: readonly string[]) => Object.keys(patch).every((key) => keys.includes(key));
  const commodore = typeof actor === "object" && actor.kind === "commodore";
  const liveHolds = (objectiveId: string, targets: readonly PersonHoldTarget[]): ObjectivePersonHold[] => {
    const found = store.find(objectiveId);
    return found ? targets.flatMap((target) => livePersonHold(found, target) ?? []) : [];
  };
  /**
   * 사람에게 넘긴 항목의 경계 — 사령관은 넘긴 항목을 처리하는 행위(답·승인·거절·완료·확장·스티어링·후속 폐기)를 하지 못한다.
   * 사람 쪽(사람·Objective)의 같은 행위가 그 항목을 끝내면 넘김은 「사람이 답함」으로 남아 사령관을 깨운다.
   */
  const holding = <A extends Ref, R>(targets: (body: A) => readonly PersonHoldTarget[], run: (body: A) => Promise<R> | R, settles = true, ended?: (body: A) => readonly PersonHoldTarget[]) => async (body: A): Promise<R> => {
    const held = liveHolds(body.objectiveId, targets(body));
    if (commodore) {
      if (held[0]) throw new ObjectiveStoreError("held_for_person", undefined, { target: held[0].target, reason: held[0].reason });
      return run(body);
    }
    const result = await run(body);
    if (!settles || !held.length) return result;
    // 넘김을 「사람이 답함」으로 끝낸 뒤의 목표를 돌려준다 — 화면이 응답만으로 넘김이 끝난 것을 안다.
    const settled = store.personHoldsAnswered(body.objectiveId, held, actor, ended?.(body));
    return result && typeof result === "object" && "objective" in result ? { ...result, objective: settled } as R : result;
  };
  /** 다른 곳에서 먼저 끝낸 사람의 행위 — 결과는 그대로 돌려주고, 늦은 화면이 이미 처리됐음을 말하게 표시한다. */
  const noteRepeated = <A extends Ref, R extends object>(over: (found: Objective, body: A) => boolean, run: (body: A) => Promise<R> | R) => async (body: A): Promise<R> => {
    const found = commodore ? null : store.find(body.objectiveId);
    const repeated = !!found && over(found, body);
    const result = await run(body);
    return repeated ? { ...result, repeated: true } : result;
  };
  const missionKinds = (patch: MissionPatchInput): ObjectiveEditKind[] => [
    ...(patch.text !== undefined || patch.title !== undefined || patch.done !== undefined ? ["missions" as const] : []),
    ...(patch.prerequisites !== undefined || patch.why !== undefined ? ["lineup" as const] : []),
    ...(patch.member !== undefined ? ["member" as const] : []),
  ];
  return {
    // 첨부 등 바이트를 받는 경계도 같은 실행 중 편집 규칙과 귀속을 쓴다.
    unlessBusy, steerable, edited, markEdited,
    patch: steerable(({ patch }: Ref & { patch: PatchObjectiveInput }) => only(patch, ["title", "note", "launch"]), async ({ objectiveId, patch }) => {
      const { title, launch: preset, ...own } = patch;
      const before = store.find(objectiveId);
      if (title !== undefined) await launch.rename(objectiveId, title);
      if (preset) await launch.setPreset(objectiveId, preset);
      const current = title !== undefined || preset ? store.find(objectiveId) : before;
      if (!current) throw new ObjectiveStoreError("unknown_objective");
      const kinds: ObjectiveEditKind[] = [];
      if (title !== undefined) kinds.push("title");
      if (own.note !== undefined) kinds.push("note");
      // 제목·기동 좌표는 별도 경계에서 먼저 바뀐다. 보드에 쓸 내용이 있으면 편집 기록도 그 쓰기에 싣는다.
      const changed = current === before
        ? own.note !== undefined && own.note !== current.note
        : kinds.length > 0 && !isDeepStrictEqual(boardContent(before), boardContent({ ...current, note: own.note ?? current.note }));
      if (Object.keys(own).length) {
        const input = { ...own, ...(own.planRequest !== undefined ? { planRequestBy: actor } : {}) };
        return objective(store.patch(objectiveId, input, changed ? { kinds, by: actor } : undefined));
      }
      return objective(changed ? markEdited(objectiveId, kinds) : current);
    }),
    editBrief: steerable(() => true, ({ objectiveId, brief, attachments }: Ref & { brief: string; attachments: readonly BriefAttachmentInput[] }) =>
      objective(store.briefEdit(objectiveId, brief, attachments, actor))),
    // 빈 선택 완료도 사람에게 넘긴 후속 선택을 지킨다. 미선택 후보는 완료 뒤에도 채택할 수 있다.
    complete: noteRepeated((found, body: CompleteAction) => !body.undone && !!found.done, holding((body: CompleteAction) => (body.undone ? [] : ["review", "followup"]), unlessBusy(async (body: CompleteAction) => {
      if (body.undone) return objective(await launch.reopen(body.objectiveId, options(body)));
      if (!body.followups?.length) return objective(await launch.complete(body.objectiveId, options(body)));
      // 화면은 자기 UUID를 쓴다. 도구가 생략하면 목표·완료 회차·후보·rev로 정해 동시 재시도와 재시작 뒤에도 같은 배치를 가리킨다.
      // 완료 회차는 완료를 푼 수(완료 해제·확장)다 — 버린 후보를 다음 회차에서 고르면 rev 가 같아도 새 배치가 된다.
      const current = store.find(body.objectiveId);
      const counts = current?.actionCounts;
      const round = (counts?.reopen ?? 0) + (counts?.extend ?? 0);
      const selection = body.followups.map(({ id, rev }) => JSON.stringify([id, rev])).sort();
      const hex = createHash("sha256").update(JSON.stringify(["objectives.followup-batch", body.objectiveId, round, selection])).digest("hex");
      const batchId = body.batchId ?? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      const batch = { batchId, followups: body.followups };
      // 사령관이 받은편지함에 남은 후보를 고르면 원래 완료 기록을 유지한 채 화면과 같은 채택 경로를 쓴다.
      if (commodore && current?.done) return objective(await launch.adoptFollowups(body.objectiveId, batch, options(body)));
      return objective(await launch.completeWithFollowups(body.objectiveId, batch, options(body)));
    }), true, (body: CompleteAction) => (body.undone ? [] : ["followup"]))),
    extend: holding(() => ["review"], unlessBusy((body: Ref & { context: string; direct?: boolean; criteria?: readonly VoyageCriterionInput[] }) => launch.extend(body.objectiveId, body.context, { ...options(body), direct: body.direct, criteria: body.criteria }))),
    promote: holding(() => ["review"], (body: ContextRef & { criteria?: readonly VoyageCriterionInput[] }) => launch.promote(body.objectiveId, { ...options(body), criteria: body.criteria })),
    // 항해의 판정과 기준 — 검토를 사람에게 넘긴 동안에는 사령관이 바꾸지 못한다.
    criteriaReturn: holding(() => ["review"], (body: Ref & { returns: readonly { readonly criterionId: string; readonly reason: string }[] }) => launch.criteriaReturn(body.objectiveId, body.returns, options(body))),
    criteriaChange: holding(() => ["review"], (body: Ref & { change: VoyageCriteriaChange }) => launch.criteriaChange(body.objectiveId, body.change, options(body))),
    handOff: unlessBusy(({ objectiveId }: Ref) => objective(store.handOff(objectiveId, { by: actor }))),
    // 새 구상은 기준 제안을 갈아 끼운다 — 사람에게 넘긴 제안이 서 있는 동안 사령관은 청하지 못한다.
    plan: holding(() => ["criteria"], unlessBusy((body: ContextRef) => {
      if (body.context !== undefined) store.patch(body.objectiveId, { planRequest: body.context, planRequestBy: actor });
      return launch.requestPlan(body.objectiveId, options(body));
    })),
    commence: (body: ContextRef) => {
      if (store.find(body.objectiveId)?.criteriaProposals.length) throw new ObjectiveStoreError("criteria_pending");
      // 지휘관 턴 중에는 개시하지 않는다(쓰고 있는 계획·기준과 겹친다). 대신 언제 다시 부르면 되는지와 지금 상태를 말한다 —
      // 다시 부를지는 호출자가 정하고, 여기서 예약하거나 다시 부르지 않는다.
      if (launch.busy(body.objectiveId)) {
        const state = ctx.consoleControl?.observe(body.objectiveId)?.activity;
        throw new ObjectiveStoreError("objective_busy", undefined, { retryWhen: "commander_turn_end", ...(state ? { commander: { state } } : {}) });
      }
      return launch.startCommander(body.objectiveId, options(body));
    },
    // 스티어링은 달성 표시를 거둬 검토 대기를 끝낸다.
    steer: holding(() => ["review"], (body: ContextRef) => launch.steer(body.objectiveId, options(body)).then(objective)),
    message: (body: Ref & { memberId?: string | null; text: string; attachmentIds?: readonly string[]; contextReferences?: readonly ComposerContextReference[]; checkComputer?: () => Promise<boolean>; clientSendId?: string }) =>
      launch.message(body.objectiveId, body.memberId ?? null, body.text, { ...options(body), ...(actor === "human" && body.clientSendId ? { clientSendId: body.clientSendId } : {}), ...(body.contextReferences?.length ? { contextReferences: body.contextReferences, checkComputer: body.checkComputer } : {}) }, body.attachmentIds),
    stop: ({ objectiveId }: Ref) => launch.stop(objectiveId),
    compact: ({ objectiveId }: Ref) => launch.compact(objectiveId),
    followupDiscard: holding(() => ["followup"], ({ objectiveId, candidateId }: Ref & { candidateId: string }) => objective(store.followupDiscard(objectiveId, candidateId, actor))),
    // 채택만 하기 — 목표를 완료하지 않고 고른 후보만 후속 목표로 만든다. 열린 후보가 남으면 넘긴 후속 선택은 그대로 서 있다.
    followupAdopt: holding(() => ["followup"], (body: Ref & { batchId: string; followups: readonly { id: string; rev: number }[] }) =>
      launch.adoptFollowups(body.objectiveId, { batchId: body.batchId, followups: body.followups }, options(body)).then(objective)),
    followupRetry: ({ objectiveId, batchId, candidateId }: Ref & { batchId: string; candidateId: string }) => objective(launch.retryFollowup(objectiveId, batchId, candidateId)),
    followupAbandon: ({ objectiveId, batchId, candidateId }: Ref & { batchId: string; candidateId: string }) => objective(store.followupAbandon(objectiveId, batchId, candidateId)),
    memberAdd: steerable(() => true, ({ objectiveId, member }: Ref & { member: { role: string; brief?: string; launch?: MemberLaunch } }) => objective(store.memberAdd(objectiveId, member, actor, true))),
    memberPatch: steerable(() => true, ({ objectiveId, memberId, patch }: Ref & { memberId: string; patch: MemberPatchInput }) => {
      const reservation = only(patch, ["launch"]) && !!(ctx.objectiveRecords.describe ? ctx.objectiveRecords.describe(memberId) : ctx.objectiveRecords.get(memberId));
      return edited(objectiveId, reservation ? [] : ["members"], () => launch.memberPatched(objectiveId, memberId, patch));
    }),
    memberRemove: steerable(() => true, async ({ objectiveId, memberId }: Ref & { memberId: string }) => {
      const result = await launch.memberRemoved(objectiveId, memberId);
      return objective(markEdited(objectiveId, ["members", ...(result.missionIds.length ? ["member" as const] : [])]));
    }),
    missionAdd: steerable(() => true, ({ objectiveId, mission }: Ref & { mission: MissionAddInput }) => edited(objectiveId, ["missions", ...(mission.member !== undefined ? ["member" as const] : [])], () => store.missionAdd(objectiveId, mission, { unplaced: mission.prerequisites === undefined, by: actor }))),
    missionPatch: steerable(({ objectiveId, missionId, patch }: MissionRef & { patch: MissionPatchInput }) => only(patch, ["text", "title", "member"]) && notStarted(objectiveId, missionId), ({ objectiveId, missionId, patch }) => edited(objectiveId, missionKinds(patch), () => store.missionPatch(objectiveId, missionId, patch, { by: actor }))),
    missionRemove: steerable(({ objectiveId, missionId }: MissionRef) => notStarted(objectiveId, missionId), ({ objectiveId, missionId }) => edited(objectiveId, ["missions"], () => store.missionRemove(objectiveId, missionId))),
    edge: steerable(({ objectiveId, to }: Ref & { from: string; to: string; linked?: boolean }) => notStarted(objectiveId, to), ({ objectiveId, from, to, linked }) => {
      const result = store.edgeToggle(objectiveId, from, to, undefined, linked);
      return { objective: result.changed ? markEdited(objectiveId, ["lineup"]) : result.objective, linked: result.linked };
    }),
    criterionAdd: steerable(() => true, ({ objectiveId, criterion }: Ref & { criterion: { text: string } }) => edited(objectiveId, ["criteria"], () => store.criterionAdd(objectiveId, criterion.text, actor))),
    criterionPatch: steerable(() => true, ({ objectiveId, criterionId, patch }: Ref & { criterionId: string; patch: { text: string } }) => edited(objectiveId, ["criteria"], () => store.criterionPatch(objectiveId, criterionId, patch.text))),
    criterionRemove: steerable(() => true, ({ objectiveId, criterionId }: Ref & { criterionId: string }) => edited(objectiveId, ["criteria"], () => store.criterionRemove(objectiveId, criterionId))),
    approve: holding(() => ["criteria"], ({ objectiveId, proposalId }: Ref & { proposalId: string }) => objective(store.proposalApprove(objectiveId, proposalId, actor))),
    approveAll: noteRepeated((found) => !found.criteriaProposals.length, holding(() => ["criteria"], ({ objectiveId }: Ref) => objective(store.proposalsApproveAll(objectiveId, actor)))),
    reject: holding(() => ["criteria"], ({ objectiveId, proposalId }: Ref & { proposalId: string }) => objective(store.proposalReject(objectiveId, proposalId, actor))),
    // 사령관이 넘기기 — 사령관 행위자만. 사람에게는 돌려주기(`personHoldReturn`)가 있다.
    handToPerson: ({ objectiveId, target, reason }: Ref & { target: PersonHoldTarget; reason: string }) => {
      if (typeof actor !== "object" || actor.kind !== "commodore") throw new ObjectiveStoreError("commodore_caller_required");
      return objective(store.personHold(objectiveId, { target, reason, by: actor }));
    },
    returnToCommodore: ({ objectiveId, target, annotation }: Ref & { target: PersonHoldTarget; annotation?: string | undefined }) => {
      if (commodore) throw new ObjectiveStoreError("person_caller_required");
      return objective(store.personHoldReturn(objectiveId, target, actor, annotation));
    },
    annotate: ({ objectiveId, proposalId, annotation }: Ref & { proposalId: string; annotation: string }) => objective(store.proposalAnnotate(objectiveId, proposalId, annotation, actor)),
    consultAnswer: async ({ objectiveId, consultId, answer }: Ref & { readonly consultId: string; readonly answer?: string }) => {
      const answered = store.consultAnswer(objectiveId, {
        consultId,
        ...(answer !== undefined ? { answer } : {}),
        by: actor,
      });
      await launch.deliverConsultations(objectiveId);
      const shown = store.find(objectiveId) ?? answered.objective;
      return { objective: shown, consultId: answered.consultation.id };
    },
  };
}
