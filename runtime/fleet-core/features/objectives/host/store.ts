import { boardFromDocument, documentFromBoard, documentFromObjective, type ObjectiveDocument } from "./storage-codec.js";
import { createCommanderContext, type CommanderContext } from "./commander-context.js";
import { createStandingDecisions } from "./standing-decisions.js";
import type { ObjectiveBoardStorage } from "./storage.js";
import { wakeReadSchema, type WakeReadState } from "./wake-changes.js";
import { missionDispatch } from "@fleet-console/protocol/features/objectives/shared/signals";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import { readObjectiveLaunch, readSubagentCalls, type ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import { type ObjectiveDescription } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import type { ConsoleTurnFailure } from "@fleet-console/protocol/features/execution/shared/control";

import { ATTACHMENT_TYPES, MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, attachmentName, imageInfo, type BriefAttachmentInput } from "./attachments.js";
import { FOLLOWUPS_AT_REVIEW_HINT, followupsJudgeable, heldItemStands, type HoldSubject } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { RESULT_LIMITS, VIDEO_EXTENSIONS, type SealedVideo, type CompletionResultInput, type EvidenceMetadata, type ObjectiveResult, type PrObservation, type ResultInput, type ResultPatch } from "@fleet-console/protocol/features/objectives/shared/results";
import { artifactTarget, checkedResultInput, completionResultsSchema, evidenceMetadataSchema, patchedResultInput, prObservationSchema, prTarget, resultIdentity, ResultValidationError, storedEvidenceSchema, storedResultsSchema } from "./schemas/results.js";
import { EVIDENCE_EXTENSIONS, type EvidenceBytes, type VideoBytes } from "./evidence.js";
import { deriveFailedOutcome } from "./views.js";
import { storedDecisionHeader } from "../../commodore/host/schemas/questions.js";
import {
  objectiveActionSchema,
  objectiveActorSchema,
  objectiveMemberHistorySchema,
  objectiveRequestSourceSchema,
  storedConsultationsSchema,
  storedDecisionFieldsSchema,
  storedExtensionsSchema,
  storedPersonHoldSchema,
  storedSteerNoticesSchema,
  storedSwarmReportSchema,
  voyageCriterionSchema,
} from "./schemas/types.js";
import {
  criterionSealed,
  isExecutionMode,
  runsWithoutMissions,
  MAX_CRITERION_EVIDENCE,
  MAX_CRITERION_EVIDENCE_WHAT,
  MAX_CRITERION_REASON,
  MAX_RECORD_LINE,
  MAX_VOYAGE_CRITERIA,
  MAX_VOYAGE_CRITERION_TEXT,
  type StoredCriterion,
  type VoyageCriteriaChange,
  type VoyageCriterionInput,
  type ExecutionMode,
  type SwarmReport,
  type SwarmReportRecommendation,
  MAX_CRITERIA,
  MAX_OBJECTIVE_ACTIONS,
  type ObjectiveActor, type ObjectiveReviewer, type ObjectiveAction,
  MAX_FOLLOWUPS,
  MAX_FOLLOWUP_BATCHES,
  MAX_FOLLOWUP_DISCARDED,
  MAX_RECORDS,
  MAX_MEMBERS,
  MAX_MISSIONS, MAX_MISSION_TEXT, settled,
  MAX_NOTE,
  REMOVED_RETENTION_MS,
  COMMODORE_TIDY_PREFIX,
  awaitingHandoff,
  awaitingReview,
  evidenceView,
  followupSettled,
  graphOf,
  hasCycle,
  lineupOrder,
  observableEvidence,
  withValidHandoff,
  withoutMet,
  type CriterionProposalInput,
  type ObjectiveCriterionProposal,
  type ObjectiveAttachment,
  type ObjectiveEditKind,
  type Objective,
  type ObjectiveMessage,
  type ObjectiveMessageDelivery,
  type ObjectiveMemberFailure,
  type ObjectiveMemberUnreported,
  type SettledTurn,
  type ObjectiveEvent,
  OBJECTIVE_FILE,
  type MemberLaunch,
  type MemberNext,
  type ObjectiveLaunchNext,
  notAppliedFailure,
  heldNextOutcome,
  type HostCoordinates,
  type StoredMember,
  type StoredHandoff,
  type StoredMerge,
  type PlanInput,
  type MissionAddInput,
  type MissionPatchInput,
  type StoredEdge,
  type StoredObjective,
  type PendingCommander,
  type StoredRecord,
  type StoredMission,
  type FollowupBodyInput,
  type FollowupEvidence,
  type FollowupHistory,
  type FollowupItemState,
  type FollowupReviseInput,
  type StoredFollowup,
  type StoredFollowupBatch,
  type StoredFollowupItem,
  type StoredOrigin,
  type Decision,
  MAX_COMMODORE_WHY,
  MAX_DECISION_ANSWER,
  MAX_DECISION_QUESTION,
  MAX_CONSULTATION_TEXT,
  type StoredConsultation,
  MAX_PERSON_HOLD_REASON,
  MAX_RETURN_ANNOTATION,
  type ObjectivePersonHold,
  type PersonHoldTarget,
  type StoredPersonHold,
  MAX_CONTEXT,
  MAX_STEER_NOTICES,
  MAX_STEER_NOTICE_TEXT,
  type ObjectiveSteerNotice,
  type ObjectiveSubagents,
  SHOWN_SUBAGENTS,
} from "@fleet-console/protocol/features/objectives/shared/types";

/**
 * 목표 저장소 — Theater 의 목표 폴더(`workspaces/<프로젝트>/objectives`) 안에 목표마다 디렉터리 하나.
 *
 * ```
 * <objectiveId>/objective.json                        레코드 하나(보드 자리 rank 를 포함한다)
 * <objectiveId>/attachments/<attachmentId>.<확장자>     그 목표에 붙인 이미지
 * ```
 *
 * 디렉터리 이름과 레코드의 키는 목표 id 다. 첫 기동 전 제목·그룹·시각·프리셋은 `pending` 에 있고,
 * 지휘관이 태어난 뒤에는 Objective 이 진실이다. `pending` 없이 Objective 만 없으면 삭제 유예 중이라 숨긴다.
 * 삭제가 복원 불가로 확정될 때(`forget`) 디렉터리를 통째로 지운다.
 *
 * 목록은 폴더를 한 번 읽어 캐시에 올리고, Console 이 이 저장소의 유일한 쓰는 쪽이라 파일 잠금도 감시도 두지 않는다.
 * 도메인 변경은 한 곳(`commit`)을 지나 **그 목표의 파일 한 건**에 tmp→rename 으로 쓰이고, 쓰기가 성공한 뒤에야 캐시가
 * 갈리고 마지막에 사건으로 방송된다 — 쓰기가 실패하면 캐시와 디스크가 함께 이전 상태로 남는다.
 * PR 조회의 stale 전환과 같은 오류의 재확인 시각만 메모리에서 갱신한다. 오류 내용·성공 관측은 계속 영속한다.
 */

export const onlyTitleEdited = (objective: Pick<Objective, "edited">) =>
  objective.edited?.kinds.length === 1 && objective.edited.kinds[0] === "title";

export class ObjectiveStoreError extends Error {
  constructor(readonly code: string, message?: string, readonly details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "ObjectiveStoreError";
  }
}

export interface ObjectiveStoreOptions {
  readonly storage?: ObjectiveBoardStorage | undefined;
  /** 현재 연결된 사령관의 목표 디렉터리. 소유 저장소를 쓸 수 없으면 null. */
  readonly documentContext?: (commodoreId: string) => import("./storage-codec.js").ObjectiveDocumentContext;
  readonly dirOf: (commodoreId: string) => string | null;
  readonly commodoreIds?: () => readonly string[];
  readonly objectiveRecords: { get(id: string): ObjectiveRecord | null; list(): readonly ObjectiveRecord[]; describe?(id: string): ObjectiveDescription | null; readonly groups?: { get(id: string): { readonly commodoreId: string } | null } };
  readonly emit: (event: ObjectiveEvent, source?: "pr-observation") => void;
  readonly now?: () => number;
  /** 떠 있는 채팅의 호스트 좌표 — 턴 뒤 예약이 적용됐는지 투영이 가른다. 떠 있는 채팅이 아니거나 모르면 null. */
  readonly coordinates?: (objectiveId: string) => HostCoordinates | null;
  /** 떠 있는 세션이 광고한 도구 이름 — 모르면 null(표시하지 않는다). */
  readonly advertisedTools?: (objectiveId: string) => readonly string[] | null;
  /** 호스트가 떠 있는 구성원의 모델을 바꿀 수 있다 — 메뉴가 「지금·이번 턴 뒤」를 말한다. */
  readonly liveSwitch?: boolean;
  /** 공개 콘솔 제어 관측 — 실패 outcome 및 상태 투영에 쓴다. */
  readonly observe?: (objectiveId: string) => { readonly generation?: string; readonly lifecycle: string; readonly activity: string; readonly output?: { readonly outcome?: string } } | null;
  /** 임무에 담당 시각이 새로 남으면 — 무보고 감시를 걸 때 쓴다. */
  readonly onAssignment?: (objectiveId: string) => void;
}

/** 새 목표의 목표 고유값 — Objective 은 부르는 쪽이 먼저 만든다. */
export interface ObjectiveInit {
  readonly note?: string;
  readonly attachments?: readonly BriefAttachmentInput[];
  readonly dueDate?: string | null;
  readonly today?: boolean;
  /** 달성 기준 — 있으면 항해로 태어난다. */
  readonly criteria?: readonly VoyageCriterionInput[];
  readonly by?: ObjectiveActor;
  readonly addedBy?: StoredObjective["addedBy"];
  readonly requestSource?: StoredObjective["requestSource"];
  readonly executionMode?: ExecutionMode;
  /** 후속으로 태어난 목표 — 원본 목표·후보·배치와 근거. */
  readonly origin?: StoredOrigin;
}

/** 항해의 기준 — 다듬은 값. 한 건이라도 맞지 않으면 던진다. */
export function checkedVoyageCriteria(input: readonly VoyageCriterionInput[] | undefined): readonly VoyageCriterionInput[] {
  if (!input?.length) throw new ObjectiveStoreError("criteria_required", undefined, { hint: `A Voyage needs 1–${MAX_VOYAGE_CRITERIA} criteria.` });
  if (input.length > MAX_VOYAGE_CRITERIA) throw new ObjectiveStoreError("too_many_criteria", undefined, { limit: MAX_VOYAGE_CRITERIA });
  return input.map(({ text, evidence }) => {
    const parsed = voyageCriterionSchema.safeParse({ text, evidence });
    if (!parsed.success) throw new ObjectiveStoreError("invalid_criteria", undefined, { limits: { text: MAX_VOYAGE_CRITERION_TEXT, what: MAX_CRITERION_EVIDENCE_WHAT } });
    return parsed.data;
  });
}

/**
 * 새 목표의 수행 방식 — 기준이 있으면 항해, 없으면 Swarm이다. 옛 방식은 이미 만든 목표에만 남고 새로 만들 수 없다.
 * 모든 생성(도구·후속 채택·화면)이 이 저장 경로를 지나므로 여기서 거절한다.
 */
export function newObjectiveMode(init: Pick<ObjectiveInit, "criteria" | "executionMode">): "swarm" | "voyage" {
  const mode = init.executionMode ?? (init.criteria?.length ? "voyage" : "swarm");
  if (!runsWithoutMissions(mode)) throw new ObjectiveStoreError("legacy_mode_closed", undefined, { hint: "New objectives are Swarm, or Voyage with criteria." });
  if (mode === "voyage") checkedVoyageCriteria(init.criteria);
  else if (init.criteria?.length) throw new ObjectiveStoreError("swarm_no_criteria");
  return mode;
}

/** 봉인에 담는 증거 — 공유 폴더에서 읽은 파일이나 관찰할 링크. */
export type CriterionSealItem =
  | { readonly file: EvidenceBytes | VideoBytes; readonly label?: string }
  | { readonly url: string; readonly kind: "pr" | "artifact"; readonly label?: string };

/** 완료와 함께 고른 후보 — 화면이 본 rev 와, 고른 순간 동결할 기동 조건. */
export interface FollowupSelection {
  readonly batchId: string;
  readonly followups: readonly { readonly id: string; readonly rev: number }[];
  readonly launch: StoredFollowupBatch["launch"];
}

/** 정리한 에이전트 Objective 과 그때의 제목, 에이전트가 댄 이유. */
export interface TidyActor {
  readonly objectiveId: string;
  readonly title: string | null;
  readonly reason?: string;
}

export interface ObjectivePatch {
  readonly note?: string;
  readonly planRequest?: string;
  readonly planRequestBy?: ObjectiveActor;
  readonly dueDate?: string | null;
  readonly today?: boolean;
}

export interface ObjectiveStore {
  readCommanderContext(objective: Objective, sessionLabel?: string): CommanderContext | undefined;
  standingDecisions(objectiveId: string): readonly { readonly id: string; readonly text: string }[];
  manageStanding: ReturnType<typeof createStandingDecisions>["manageStanding"];
  list(commodoreId: string): readonly Objective[];
  /** 한 사령관의 목표 기록 — 보관 포함, 정리(removed) 제외. 보드 검색의 원본이다. */
  records(commodoreId: string): readonly Objective[];
  /** 알려진 모든 Theater 의 목표. */
  all(): readonly Objective[];
  /** 같은 가시성 경계에서 PR 관찰에 필요한 값만 읽는다. 화면·임무·구성원 투영은 만들지 않는다. */
  prTargets(): readonly { readonly objectiveId: string; readonly done: boolean; readonly result: Extract<ObjectiveResult, { kind: "pr" }> }[];
  forgetOwner(commodoreId: string): void;
  find(objectiveId: string): Objective | null;
  wakeReads(objective: Objective): WakeReadState;
  saveWakeReads(objective: Objective, reads: WakeReadState): void;
  /** 증거 공유 디렉터리 — 지휘관과 구성원이 같이 쓰고, 봉인은 이 안의 파일만 받는다. */
  sharedDir(commodoreId: string, objectiveId: string): string;
  /** 증거 공유 디렉터리의 읽기 전용 자리 — 없거나 링크·일반 디렉터리가 아니면 null 을 돌려 만들고 건드리지 않는다. */
  sharedPath(commodoreId: string, objectiveId: string): string | null;
  /** 지휘관의 담당 Objective 들 — 지휘관 Objective 이 이미 사라진 뒤에도 레코드에서 찾는다. */
  /** 이 Objective 이 맡은 목표와 구성원. */
  findMember(objectiveId: string): { readonly objective: Objective; readonly memberId: string; readonly missionId: string | null } | null;
  /** 새 목표 레코드를 세운다 — pending 이 없으면 기존 Objective 을 입양한다. */
  adopt(objectiveId: string, init: ObjectiveInit, pending?: PendingCommander): Objective;
  pending(objectiveId: string): PendingCommander | null;
  patchPending(objectiveId: string, patch: Partial<PendingCommander>): Objective;
  launched(objectiveId: string): Objective;
  removePending(objectiveId: string): void;
  /** 기동 전 목표를 합친다 — 받은 기록에 원본을 보존한 뒤 독립 원본을 거둔다. */
  tidyMerge(targetId: string, sourceIds: readonly string[], by: TidyActor): Objective;
  /** 옛 정리 표시를 무손실 보관으로 이관했다 — Objective이 보관된 뒤에만 확정한다. */
  migratedRemoval(objectiveId: string): Objective;
  patch(objectiveId: string, input: ObjectivePatch, edit?: { kinds: readonly ObjectiveEditKind[]; by: ObjectiveActor }): Objective;
  /** Objective 쪽 값(제목·그룹·모델)이 바뀌었다 — 저장은 그대로, 합친 화면 모양만 다시 방송한다. */
  refresh(objectiveId: string): void;
  /** 현재 세션의 실패 ledger — 모델 턴이나 영속 목표 기록과 별개다. */
  memberFailure(memberId: string): ObjectiveMemberFailure | undefined;
  settleMemberFailure(memberId: string, failure: ConsoleTurnFailure | null): ObjectiveMemberFailure | undefined;
  /** 마지막으로 정산한 구성원 턴 — 재시작 뒤에도 남아 같은 턴을 다시 알리지 않는다. */
  memberTurn(memberId: string): SettledTurn | undefined;
  setMemberTurn(memberId: string, turn: SettledTurn): void;
  /** 구성원이 마지막으로 메시지를 전달한 턴을 본 시각. */
  memberDelivered(memberId: string): number | undefined;
  setMemberDelivered(memberId: string, at: number): void;
  /** 지휘관의 세션 간 메시지가 이 구성원에게 닿았다(본문 없음). */
  recordDispatch(memberId: string, at: number): void;
  /** 메시지 로그에 한 통을 남긴다. 전달을 시도하기 전에 부른다. */
  appendMessage(objectiveId: string, message: ObjectiveMessage): ObjectiveMessage;
  /** 같은 messageId 의 전달 상태만 고친다. 없으면 그대로 둔다. */
  setMessageDelivery(objectiveId: string, messageId: string, delivery: ObjectiveMessageDelivery): void;
  /** 아직 닿지 않은 메시지. */
  heldMessages(objectiveId: string): readonly ObjectiveMessage[];
  messages(objectiveId: string): readonly ObjectiveMessage[];
  /** 이 세션에 채널 안내를 이미 실었는가. */
  channelTold(objectiveId: string, sessionId: string): boolean;
  markChannelTold(objectiveId: string, sessionId: string): void;
  /** 그 구성원의 마지막 발주와 수신 — 발주가 없으면 null. */
  memberDispatch(memberId: string): { readonly at: number; readonly receivedAt: number | null } | null;
  recordReceipt(memberId: string, at: number): void;
  /** 무보고 통지를 이미 보낸 보고 기대 시각. */
  unreportedNoticeFor(memberId: string): number | undefined;
  setUnreportedNoticeFor(memberId: string, at: number): void;
  /** 실패 없이 닫힌 턴의 무보고 — 실패 ledger 와 같은 수명이다. null 이면 거둔다. */
  settleMemberUnreported(memberId: string, unreported: ObjectiveMemberUnreported | null): void;
  /** 지휘관의 명시적 재발주 — 실패와 무보고의 inbox 표시만 해소한다. */
  acknowledgeMemberFailure(memberId: string): void;
  recordMemberNotificationFailure(memberId: string, failure: NonNullable<ObjectiveMemberFailure["notificationFailure"]>, signal?: "failure" | "unreported"): void;
  /** 지휘관 Objective 이 복원 불가로 사라졌다 — 레코드와 첨부를 지운다. 담당이었다면 그 임무의 연결을 푼다. */
  forget(objectiveId: string): void;
  complete(objectiveId: string, by?: ObjectiveActor): Objective;
  reopen(objectiveId: string, lifecycleIntent?: StoredObjective["lifecycleIntent"], by?: ObjectiveActor): Objective;
  /** 완료 복원은 의도만 먼저 쓰고, 호스트가 복원한 뒤 회차를 시작한다. */
  extend(objectiveId: string, context: string, lifecycleIntent?: StoredObjective["lifecycleIntent"], by?: ObjectiveActor, direct?: boolean): Objective;
  lifecycleIntent(objectiveId: string): StoredObjective["lifecycleIntent"];
  acknowledgeObjectiveIntent(objectiveId: string, requestId: string): void;
  /** 인계 대기의 목표를 검토 대기로 넘긴다 — 인계 기록을 남긴다. */
  handOff(objectiveId: string, input: { readonly by: ObjectiveActor }): Objective;
  /** Swarm 지휘관의 결과 보고를 저장해 검토 대기로 넘긴다. */
  swarmReport(objectiveId: string, input: { readonly by: "commander" | ObjectiveReviewer; readonly summary: readonly string[]; readonly files: readonly string[]; readonly recommendation?: SwarmReportRecommendation }): Objective;
  /** Swarm을 기준이 있는 항해로 승격한다. 구성원·공유 폴더·보고는 그대로이고 개시된 상태로 이어진다. */
  promote(objectiveId: string, by: ObjectiveReviewer, criteria: readonly VoyageCriterionInput[], context?: string): Objective;
  /** 지휘관이 항해의 기준 하나에 증거를 봉인한다. 다시 봉인하면 앞 봉인을 갈아 끼운다. */
  criterionSeal(objectiveId: string, criterionId: string, summary: string, items: readonly CriterionSealItem[]): Objective;
  /** 모자란 기준만 봉인을 풀고 이유와 함께 돌려보낸다. */
  criteriaReturn(objectiveId: string, returns: readonly { readonly criterionId: string; readonly reason: string }[], by: ObjectiveReviewer): Objective;
  /** 항해의 기준을 더하거나 고치거나 뺀다. 고친 기준의 봉인만 풀린다. */
  criteriaChange(objectiveId: string, change: VoyageCriteriaChange, by: ObjectiveReviewer): Objective;
  /** 항해의 다음 회차 — 앞 기준과 봉인을 남기고 새 기준을 더한다. */
  voyageExtend(objectiveId: string, criteria: readonly VoyageCriterionInput[], context: string, by: ObjectiveReviewer): Objective;
  /** `unplaced` — 사람이 선행 없이 더한 임무는 미분류로 들어간다(지휘관이 자리를 잡는다). */
  missionAdd(objectiveId: string, input: MissionAddInput, options?: { readonly unplaced?: boolean; readonly by?: ObjectiveActor }): Objective;
  missionPatch(objectiveId: string, missionId: string, input: MissionPatchInput, options?: { readonly by?: ObjectiveActor }): Objective;
  /** 기동으로 처음 선 담당의 임무에 배정 시각이 없으면 지금으로 남긴다. 이미 있으면 그대로 둔다. */
  noteAssignments(objectiveId: string, memberIds: readonly string[]): void;
  /** 이 침묵 시작 시각으로 이미 지휘관에게 알렸으면 그 시각. */
  reportWokenFor(objectiveId: string, missionId: string): number | undefined;
  /** 깨움을 보낸 침묵 시작 시각을 남긴다. 보드 변경 시각은 움직이지 않는다. */
  markReportWake(objectiveId: string, missionId: string, since: number): void;
  /** stop 을 보드 사실로 남기거나(true, 지금 시각) 지시가 다시 닿아 거둔다(false). 보드 변경 시각은 미루지 않는다. */
  setStopped(objectiveId: string, stopped: boolean): Objective;
  /** 지휘관의 완료 — 기록·완료·선택 결과물을 한 번에 저장한다. 결과물은 임무의 현재 연결로 남는다. */
  missionDone(objectiveId: string, missionId: string, lines: readonly string[], results?: readonly CompletionResultInput[], finish?: {
    readonly files?: readonly { file: EvidenceBytes; metadata: Pick<CompletionResultInput, "label" | "note"> }[];
    readonly marks?: readonly { id: string; evidence: string }[];
    readonly handOff?: boolean;
  }): Objective;
  /** 사람이 이 임무의 기록을 모두 읽었다. 이미 읽었으면 쓰지 않는다. */
  missionSeen(objectiveId: string, missionId: string): Objective;
  missionRemove(objectiveId: string, missionId: string): Objective;
  memberAdd(objectiveId: string, input: { readonly role: string; readonly brief?: string; readonly launch?: MemberLaunch }, by: ObjectiveReviewer, markEdited?: boolean): Objective;
  memberPatch(objectiveId: string, memberId: string, patch: { readonly role?: string; readonly brief?: string | null; readonly launch?: MemberLaunch | null }): Objective;
  /**
   * 띄운 구성원의 기동 기록 — 이번 턴 뒤 예약(next)·예약을 취소할 때 돌아갈 선택(launch). 사람의 편집이 아니라
   * 기동 경로의 사실이라 편집 기록을 쌓지 않는다. null 은 지운다.
   */
  memberLaunchState(objectiveId: string, memberId: string, patch: { readonly next?: MemberNext | null; readonly launch?: MemberLaunch | null; readonly launchBy?: StoredMember["launchBy"] }): Objective;
  /** 저장된 구성원 그대로 — 예약의 실행값·이전 선택처럼 화면 모양에 싣지 않는 값을 기동 경로가 읽는다. 없으면 null. */
  storedMember(objectiveId: string, memberId: string): StoredMember | null;
  /**
   * 지휘관의 이번 턴 뒤 예약(commanderNext)을 기록하거나 거둔다. 보드 편집이 아니라 기동 경로의 사실이라
   * 편집 기록과 boardUpdatedAt을 쌓지 않는다. null은 지운다.
   */
  commanderLaunchState(objectiveId: string, patch: { readonly next?: MemberNext | null }): Objective;
  /** 저장된 지휘관의 이번 턴 뒤 예약 그대로 — 없으면 null. */
  storedCommanderNext(objectiveId: string): MemberNext | null;
  memberRemove(objectiveId: string, memberId: string): { readonly objective: Objective; readonly removed: StoredMember; readonly missionIds: readonly string[] };
  /** 간선 토글 — `from` 이 `to` 의 선행. 있으면 끊고 없으면 잇는다. */
  edgeToggle(objectiveId: string, from: string, to: string, why?: string, desired?: boolean): { readonly objective: Objective; readonly linked: boolean; readonly changed: boolean };
  plan(objectiveId: string, input: PlanInput): Objective;
  setPlanning(objectiveId: string, planning: boolean): Objective;
  /**
   * 구상·개시 단계를 기록한다 — 개시는 「진행 중」으로 올리고 되돌리지 않는다. `by` 를 주면 그 손을 행위 기록(plan·commence)에
   * 남기고, 개시면 `commencedBy` 로도 남긴다 — 요청이 지휘관에게 닿은 뒤에만 준다.
   */
  recordStage(objectiveId: string, stage: "planned" | "commenced", by?: ObjectiveActor): Objective;
  setCriteriaOpen(objectiveId: string, open: boolean): Objective;
  /**
   * 서 있는 대기 항목을 사람에게 넘긴다(사유와 함께). 같은 대상의 넘김은 갈아 끼운다.
   */
  personHold(objectiveId: string, input: { readonly target: PersonHoldTarget; readonly reason: string; readonly by: Extract<ObjectiveActor, { kind: "commodore" }> }): Objective;
  /** 사람이 넘겨받은 항목을 사령관에게 돌려준다 — 넘김은 「돌려줌」으로 끝난다. 서 있는 넘김이 없으면 `not_held`. */
  personHoldReturn(objectiveId: string, target: PersonHoldTarget, by: ObjectiveReviewer, annotation?: string): Objective;
  /**
   * 사람 쪽 행위 뒤 — 행위 전에 서 있던 넘김(`before`) 가운데 그 항목이 사라진 것을 「사람이 답함」으로 끝낸다.
   * 그새 같은 대상에 새 넘김이 섰으면 건드리지 않는다. `ended` 대상은 항목이 남아 있어도 이 행위로 사람의 선택이 끝났다(완료 뒤 남은 후속).
   */
  personHoldsAnswered(objectiveId: string, before: readonly ObjectivePersonHold[], by: ObjectiveReviewer, ended?: readonly PersonHoldTarget[]): Objective;
  /** 새 작업(스티어링)이 생겼다 — 앞선 충족 판단을 모두 거두고, 비어 있지 않은 공지는 지휘관 보드 공지로 남긴다. */
  clearMet(objectiveId: string, by?: ObjectiveActor, steerContext?: string): Objective;
  /** 해당 목표에 스티어링으로 덧붙여 전달된 지휘관 전용 공지 목록. */
  steerNotices(objectiveId: string): readonly ObjectiveSteerNotice[];
  criterionAdd(objectiveId: string, text: string, by: ObjectiveActor): Objective;
  criterionPatch(objectiveId: string, criterionId: string, text: string): Objective;
  criterionRemove(objectiveId: string, criterionId: string): Objective;
  /** 지휘관이 기준 하나를 충족(근거와 함께) 또는 미충족으로 표시한다. */
  criterionMet(objectiveId: string, criterionId: string, evidence: string | null): Objective;
  proposalApprove(objectiveId: string, proposalId: string, by?: ObjectiveActor): Objective;
  proposalsApproveAll(objectiveId: string, by?: ObjectiveActor): Objective;
  proposalReject(objectiveId: string, proposalId: string, by?: ObjectiveActor): Objective;
  proposalAnnotate(objectiveId: string, proposalId: string, annotation: string, by?: ObjectiveActor): Objective;
  /** 사람의 편집을 쌓는다 · null 이면 지운다. 바뀐 것이 없으면 쓰지 않는다. */
  setEdited(objectiveId: string, kinds: readonly ObjectiveEditKind[] | null, by?: ObjectiveActor): Objective;
  resultUpdate(objectiveId: string, resultId: string, patch: ResultPatch): Objective;
  resultRemove(objectiveId: string, resultId: string): Objective;
  /** 조회를 시작한 대상이 그대로 있을 때만 사실을 갱신한다. 지휘관 편집 시각·충족 판단은 바꾸지 않는다. */
  resultObserved(objectiveId: string, resultId: string, url: string, observation: PrObservation): void;
  evidenceRemaining(objectiveId: string): { files: number; bytes: number };
  evidenceSeal(objectiveId: string, ownerObjectiveId: string, input: EvidenceBytes): EvidenceMetadata;
  evidenceRead(objectiveId: string, resultId: string): Promise<{ readonly data: Buffer; readonly metadata: EvidenceMetadata }>;
  /** 봉인한 동영상의 파일 — 크고 부분 요청으로 나가므로 읽지 않고 자리만 준다. 동영상이 아니면 null. */
  sealedVideo(objectiveId: string, videoId: string): { readonly file: string; readonly video: SealedVideo } | null;
  evidenceCollect(): void;
  attachmentAdd(objectiveId: string, input: BriefAttachmentInput): { readonly objective: Objective; readonly attachment: ObjectiveAttachment };
  /** 브리핑·새 첨부·편집 귀속을 한 레코드 쓰기로 확정한다. 기존 첨부는 보존한다. */
  briefEdit(objectiveId: string, note: string, attachments: readonly BriefAttachmentInput[], by: ObjectiveActor): Objective;
  attachmentRemove(objectiveId: string, attachmentId: string): Objective;
  /** 첨부 파일의 절대 경로 — 서버 안(파일 서빙·지휘관의 도구 응답)에서만 쓴다. */
  attachmentPath(objective: Objective, attachment: ObjectiveAttachment): string;
  /** 후속 후보 — 지휘관만 쓴다. 활성(open·selected) 은 목표당 상한까지. 끝난 목표에는 쓰지 않는다. */
  followupAdd(objectiveId: string, body: FollowupBodyInput): Objective;
  /** open 후보만 고친다 — rev 가 오른다. */
  followupRevise(objectiveId: string, candidateId: string, patch: FollowupReviseInput): Objective;
  /** 지휘관이 자기 open 후보를 거둔다 — 흔적 없이 빠진다. */
  followupWithdraw(objectiveId: string, candidateId: string): Objective;
  /** 사람이 open 후보를 버린다 — 제목·요약과 시각만 흔적으로 남는다(멱등). */
  followupDiscard(objectiveId: string, candidateId: string, by?: ObjectiveActor): Objective;
  /** 고른 후보의 rev 를 검증하고 완료·배치·후보 잠금을 한 번에 쓴다. 같은 배치는 그대로 돌려준다. */
  completeWithFollowups(objectiveId: string, selection: FollowupSelection, by?: ObjectiveActor): { readonly objective: Objective; readonly fresh: boolean };
  /** 완료와 무관하게 고른 후보만 배치로 만든다 — 검토 대기나 완료 뒤에만. 목표의 완료·검토 상태는 그대로다. 같은 배치는 그대로 돌려준다. */
  followupAdopt(objectiveId: string, selection: FollowupSelection, by?: ObjectiveActor): { readonly objective: Objective; readonly fresh: boolean };
  /** 배치 항목의 생성 결과를 기록한다. 끝난 항목(created·deleted)은 후보 목록에서 빠지고 배치에만 남는다. */
  followupSettle(objectiveId: string, batchId: string, candidateId: string, next: { readonly state: FollowupItemState; readonly objectiveId?: string; readonly error?: string; readonly attempted?: boolean }): Objective;
  /** failed·confirming 항목을 다시 creating 으로 — 같은 스냅샷·같은 키로 다시 확인하거나 만든다. */
  followupRetry(objectiveId: string, batchId: string, candidateId: string): Objective;
  /** failed 항목을 포기한다 — 후보는 같은 rev 의 open 으로 돌아간다. */
  followupAbandon(objectiveId: string, batchId: string, candidateId: string): Objective;
  /** 저장된 배치 그대로 — 동결된 기동 조건과 스냅샷 원형. 원본이 보이지 않으면 null. */
  followupBatch(objectiveId: string, batchId: string): StoredFollowupBatch | null;
  /** 이 id 에 목표 레코드가 있는가 — 후속 재시도의 중복 생성을 막는다. */
  recorded(objectiveId: string): boolean;
  /**
   * 사령관의 보드 결정. decisionId 가 없으면 새로 남기고, 있으면 그 항목의 질문·답을 고친다.
   * 자문·기준·권한은 바꾸지 않는다. 지휘관은 편집 표식과 행위 기록으로 다시 읽는다.
   */
  decisionUpdate(objectiveId: string, input: {
    readonly decisionId?: string;
    readonly header?: string;
    readonly question?: string;
    readonly answer: string;
    readonly why?: string;
    readonly consultId?: string;
    readonly missionId?: string;
    readonly memberId?: string;
    readonly by: Extract<ObjectiveActor, { kind: "commodore" }>;
  }): { readonly objective: Objective; readonly decision: Decision };
  /**
   * 지휘관의 자문. 질문 본문을 그대로 두고 작성자·시각은 호스트가 적는다. 보드 결정·사람 위임은 건드리지 않는다.
   */
  consultAsk(objectiveId: string, input: { readonly question: string; readonly missionId?: string }): { readonly objective: Objective; readonly consultation: StoredConsultation };
  /** 소유 사령관의 답. 생략은 추가 의견 없음으로 한 번 닫고, 같은 자문의 재답은 거절한다. */
  consultAnswer(objectiveId: string, input: { readonly consultId: string; readonly answer?: string; readonly by: ObjectiveReviewer }): { readonly objective: Objective; readonly consultation: StoredConsultation };
  /**
   * pending만 sending으로 바꾼다. 이 store의 동기 구간에서 한 번만 성공하고, 저장이 된 뒤에 캐시를 갱신한다. 다른 상태면 false.
   * 일반 읽기는 sending을 건드리지 않는다.
   */
  claimConsultationSend(objectiveId: string, consultId: string): boolean;
  /** 접수 전에 확실히 거절된 시도만 pending으로 되돌린다. sending이 아니면 그대로 둔다. */
  releaseConsultationSend(objectiveId: string, consultId: string): void;
  /** send가 접수되면 submitted. 모델이 읽었다는 뜻이 아니다. sending이 아니면 그대로 둔다. */
  submitConsultationSend(objectiveId: string, consultId: string): void;
  /** 전송 결과가 불명이면 uncertain. 자동 재전송하지 않는다. */
  failConsultationSend(objectiveId: string, consultId: string): void;
  /** 프로세스 기동 정산 — sending만 uncertain. 그 사이 끝난 시도는 자동 재전송하지 않는다. */
  settleConsultationSends(objectiveId: string): void;
}

const MAX_SEGMENT = 200;
const safeSegment = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, "_");

/** 새 자리를 벌릴 때 쓰는 걸음 — 보드 끝에 붙이거나 저장 목표를 새로 만들 때 이만큼 띄운다. */
const RANK_STEP = 1024;
/**
 * id 의 안정 해시 소수부 — 같은 밀리초에 태어난 목표들이 같은 가상 자리에 겹치지 않게 1/1024 칸으로 흩는다.
 * 1/1024 은 지금 시각(약 1.79e12 ms)에서 4 ulp 라 인접한 칸 사이에도 중간값이 남는다. 2^42 ms(약 2109년)부터는 1 ulp 로
 * 좁아지고 2^43 부터는 소수부가 사라져 다시 겹치며, 해시는 1024 칸이라 같은 밀리초의 두 목표가 겹칠 수도 있다 —
 * 겹친 두 목표는 같은 자리를 갖는다.
 */
const idFraction = (id: string): number => {
  let hash = 0x811c9dc5;
  for (let ix = 0; ix < id.length; ix += 1) hash = Math.imul(hash ^ id.charCodeAt(ix), 0x01000193) >>> 0;
  return (hash % RANK_STEP) / RANK_STEP;
};
/**
 * 레코드 없는 목표의 가상 자리 — 만든 시각의 음수다(같은 밀리초는 위 `idFraction` 이 가른다). 새로 만든 Objective 이
 * 위에 서고, 저장 목표는 양수 밴드에서 태어나므로(아래 `bottomRank`) 아무도 옮기지 않은 보드는 「레코드 없는 목표가
 * 위」다. 옮기고 나면 둘의 구분은 없다.
 */
const virtualRank = (node: Pick<ObjectiveRecord, "id" | "ts">): number => -(node.ts.createdAt + idFraction(node.id));

/** 따로 만든 Objective 처럼 아직 목표 고유값이 없는 목표 — 저장하지 않고, 첫 편집 때 지금 자리를 그대로 받아 레코드가 된다. */
// 레코드 없는 목표(새 Objective·우클릭·새 세션으로 만든 세션)의 빈 모양 — 만들어진 순간부터 목표다.
function pendingPreset(stored: StoredObjective): PendingCommander | null {
  if (!stored.pending) return null;
  const session = stored.session ?? {};
  // 시작 전 목표는 모델을 갖지 않는다. 파일에 남은 옛 model·effort·modelSpeed 는 읽지 않는다.
  return { commodoreId: stored.commodoreId ?? "", theaterId: stored.theaterId ?? "", ...(stored.theaterIdExplicit ? { theaterIdExplicit: true as const } : {}), cwd: stored.cwd ?? "", title: stored.title ?? stored.id,
    createdAt: stored.ts?.createdAt ?? 0, sessionName: typeof session.sessionName === "string" ? session.sessionName : stored.id,
    ...(typeof session.disableAutoMemory === "boolean" ? { disableAutoMemory: session.disableAutoMemory } : {}) };
}
function draftFields(preset: PendingCommander) {
  return { pending: true as const, commodoreId: preset.commodoreId, theaterId: preset.theaterId, ...(preset.theaterIdExplicit ? { theaterIdExplicit: true as const } : {}), cwd: preset.cwd, title: preset.title,
    ts: { createdAt: preset.createdAt, updatedAt: preset.createdAt }, session: { sessionName: preset.sessionName, ...(preset.disableAutoMemory !== undefined ? { disableAutoMemory: preset.disableAutoMemory } : {}) } };
}
const bareRecord = (objectiveId: string): StoredObjective => ({ id: objectiveId, rank: 0, note: "", enlisted: true, missions: [] });
/** 실행만 있는 빈 파일은 옛 가상 목표와 같다. 저장 위치가 생겼다는 이유로 터미널을 채팅으로 바꾸지 않는다. */
const hasBoardRecord = (stored: StoredObjective | undefined): boolean => !!stored && (stored.boardUpdatedAt !== undefined || stored.rank >= 0 || !!stored.note || stored.missions.length > 0 || !!stored.members?.length || !!stored.pending);
/** 목표가 되는 Objective — Console 이 띄우는 에이전트 세션(플러그인 소유 Objective 은 아니다). */

/** 파일 이름 한 칸 — `safeSegment` 는 `.`·`..` 를 그대로 두므로 이것만으로 담김이 보장되지 않는다. 여기서 먼저 막는다. */
function dirSegment(id: string): string {
  const segment = safeSegment(id);
  if (!segment || segment === "." || segment === ".." || segment.length > MAX_SEGMENT) throw new ObjectiveStoreError("unsafe_path");
  return segment;
}

/** 이미 있는 가장 가까운 조상까지 심볼릭 링크를 풀어 실경로를 만든다 — 아직 없는 경로도 「만들 자리」를 검사할 수 있다. */
function realOf(target: string): string {
  const rest: string[] = [];
  let at = path.resolve(target);
  for (;;) {
    try { return path.join(fs.realpathSync(at), ...[...rest].reverse()); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const parent = path.dirname(at);
    if (parent === at) return path.resolve(target);
    rest.push(path.basename(at));
    at = parent;
  }
}

/** 실경로 담김 — `root` 안에 있고 `root` 자신은 아니다. */
function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * 목표 디렉터리 안의 파일 한 자리 — 이름 한 칸을 붙이고, 해석한 실경로가 그 디렉터리 안인지 확인한다. 자리 자신이
 * 심볼릭 링크로 밖을 가리키면 읽지도 쓰지도 않는다(디렉터리만 검사하면 그 안의 파일 링크로 밖이 열린다).
 */
function containedFile(dir: string, name: string): string {
  const file = path.join(dir, name);
  if (!inside(realOf(dir), realOf(file))) throw new ObjectiveStoreError("unsafe_path");
  return file;
}

/**
 * 디스크의 옛 후보·배치 스냅샷에 남은 criteria 만 지운다. 후보와 배치는 그대로 두고, 목표의 달성 기준은 건드리지 않는다.
 * 모양이 깨져 있어도 던지지 않는다 — 던지면 목표 파일 전체가 격리된다.
 */
function dropLegacyFollowupCriteria(parsed: Partial<StoredObjective>): void {
  const drop = (value: unknown): void => {
    if (value && typeof value === "object" && "criteria" in value) delete (value as { criteria?: unknown }).criteria;
  };
  if (Array.isArray(parsed.followups)) for (const candidate of parsed.followups) drop(candidate);
  if (!Array.isArray(parsed.followupBatches)) return;
  for (const batch of parsed.followupBatches) {
    if (!batch || typeof batch !== "object" || !Array.isArray(batch.items)) continue;
    for (const item of batch.items) if (item && typeof item === "object") drop(item.snapshot);
  }
}

/** 깨진 파일은 덮어쓰지 않고 비켜 둔다 — 그 목표만 빈 목표가 되고 다른 목표는 그대로다. */
function quarantine(file: string): void {
  try { fs.renameSync(file, `${file}.broken-${Date.now()}-${randomUUID()}`); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

/** 목표 파일 하나 — 없으면 null, 깨졌거나 디렉터리 이름과 어긋나면 비켜 두고 null. 읽기 자체가 실패하면 전파한다. */
function readObjective(dir: string, segment: string, commodoreId: string, supplied?: StoredObjective, context?: import("./storage-codec.js").ObjectiveDocumentContext): StoredObjective | null {
  const file = path.join(dir, OBJECTIVE_FILE);
  // 밖을 가리키는 자리는 따라가지 않는다 — 링크 자신을 비켜 두어 그 목표만 빈 목표가 된다.
  if (!inside(realOf(dir), realOf(file))) { quarantine(file); return null; }
  let raw: string;
  // 없는 파일만 「레코드 없음」이다. 권한·입출력 오류를 빈 목표로 읽으면 다음 편집이 남아 있는 파일을 덮어쓴다.
  try { raw = supplied ? JSON.stringify(supplied) : fs.readFileSync(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const value = JSON.parse(raw);
    const parsed = (supplied ?? (value?.id ? boardFromDocument(value as ObjectiveDocument, context ?? { commodoreId, legacyTheaterId: "", legacyCwd: "", theaterIdOf: () => "" }) : value)) as Partial<StoredObjective>;
    // 디렉터리 이름이 곧 그 목표의 id 다 — 어긋난 파일은 이 목표의 상태가 아니다.
    if (parsed && typeof parsed === "object" && typeof parsed.id === "string" && safeSegment(parsed.id) === segment) {
      if (parsed.boardUpdatedAt !== undefined && (!Number.isFinite(parsed.boardUpdatedAt) || parsed.boardUpdatedAt < 0)) throw new ObjectiveStoreError("invalid_stored_board_time");
      if (parsed.stoppedAt !== undefined && (typeof parsed.stoppedAt !== "number" || !Number.isFinite(parsed.stoppedAt) || parsed.stoppedAt < 0)) throw new ObjectiveStoreError("invalid_stored_board_time");
      if (Array.isArray(parsed.missions) && parsed.missions.some((mission) => { const row = mission as { assignmentTs?: unknown; quietWokenFor?: unknown }; const bad = (at: unknown) => at !== undefined && (typeof at !== "number" || !Number.isFinite(at) || at < 0); return bad(row.assignmentTs) || bad(row.quietWokenFor); })) throw new ObjectiveStoreError("invalid_stored_board_time");
      if (parsed.addedBy !== undefined && typeof parsed.addedBy !== "string" && (parsed.addedBy?.kind !== "commodore" || !objectiveActorSchema.safeParse(parsed.addedBy).success)) throw new ObjectiveStoreError("invalid_stored_actor");
      if (parsed.requestSource !== undefined && !objectiveRequestSourceSchema.safeParse(parsed.requestSource).success) throw new ObjectiveStoreError("invalid_stored_request_source");
      // 미래 버전이 추가한 모드 문자열은 격리하지 않고 디스크 값을 보존한다. 문자열이 아니거나 비정상 길이만 손상으로 본다.
      if (parsed.executionMode !== undefined && (typeof parsed.executionMode !== "string" || parsed.executionMode.length === 0 || parsed.executionMode.length > 64)) throw new ObjectiveStoreError("invalid_stored_execution_mode");
      // "archive"는 완료가 보관하던 옛 버전이 디스크에 남긴 의도다 — 로드는 받아 주고, 적용 없이 승인만 한다(launch.applyObjectiveIntent).
      const intent = parsed.lifecycleIntent;
      if (intent !== undefined && (!intent || typeof intent !== "object" || typeof intent.requestId !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(intent.requestId) || (intent.action !== "archive" && intent.action !== "ensure-active"))) throw new ObjectiveStoreError("invalid_objectiveRecord_intent");
      if (intent?.extensionContext !== undefined && (intent.action !== "ensure-active" || typeof intent.extensionContext !== "string" || !intent.extensionContext.trim() || intent.extensionContext.length > MAX_CONTEXT)) throw new ObjectiveStoreError("invalid_objectiveRecord_intent");
      if (intent?.direct !== undefined && (intent.direct !== true || !intent.extensionContext || intent.extensionContext.length > MAX_MISSION_TEXT || typeof intent.by !== "object" || intent.by?.kind !== "commodore")) throw new ObjectiveStoreError("invalid_objectiveRecord_intent");
      const actors = [parsed.done?.by, parsed.handoff?.by, parsed.planRequestBy, parsed.commencedBy, intent?.by,
        ...(parsed.edited?.actors ?? []), ...(parsed.members ?? []).map((row) => row.by),
        ...(parsed.criteria ?? []).map((row) => row.by), ...(parsed.criteriaProposals ?? []).map((row) => row.annotationBy),
        ...(parsed.missions ?? []).flatMap((row) => [row.by, row.memberBy]),
        ...(parsed.followups ?? []).map((row) => row.discardedBy), ...(parsed.followupBatches ?? []).map((row) => row.by)];
      if (actors.some((actor) => actor !== undefined && !objectiveActorSchema.safeParse(actor).success)) throw new ObjectiveStoreError("invalid_stored_actor");
      if (parsed.memberHistory !== undefined && !objectiveMemberHistorySchema.safeParse(parsed.memberHistory).success) throw new ObjectiveStoreError("invalid_stored_member_history");
      if (parsed.actions !== undefined && (!Array.isArray(parsed.actions) || parsed.actions.some((action) => !objectiveActionSchema.safeParse(action).success))) throw new ObjectiveStoreError("invalid_stored_actions");
      if (parsed.actionCounts !== undefined && (!parsed.actionCounts || typeof parsed.actionCounts !== "object" || Object.entries(parsed.actionCounts).some(([kind, count]) => !objectiveActionSchema.shape.kind.safeParse(kind).success || !Number.isSafeInteger(count) || count! < 0))) throw new ObjectiveStoreError("invalid_stored_actions");
      if (parsed.steerNotices !== undefined && !storedSteerNoticesSchema.safeParse(parsed.steerNotices).success) throw new ObjectiveStoreError("invalid_stored_steer_notices");
      const extensions = storedExtensionsSchema.safeParse(parsed.extensions ?? []);
      if (!extensions.success || (parsed.extensionActive !== undefined && (parsed.extensionActive !== true || !extensions.data.length || parsed.done || parsed.handoff))) throw new ObjectiveStoreError("invalid_stored_extensions");
      const results = storedResultsSchema.safeParse(parsed.results === undefined ? [] : parsed.results);
      // 새 필드도 같은 손상 경계다. 아래 quarantine이 원본을 보존하며 다른 목표 읽기는 계속된다.
      if (!results.success) throw new ObjectiveStoreError("invalid_stored_results");
      const rawEvidence = parsed.evidence === undefined ? [] : parsed.evidence;
      if (!Array.isArray(rawEvidence) || rawEvidence.length > RESULT_LIMITS.evidenceCount + RESULT_LIMITS.pendingEvidence) throw new ObjectiveStoreError("invalid_stored_evidence");
      const evidence = rawEvidence.map((entry) => storedEvidenceSchema.safeParse(entry));
      if (evidence.some((entry) => !entry.success)) throw new ObjectiveStoreError("invalid_stored_evidence");
      const manifest = evidence.map((entry) => entry.data!);
      if (new Set(manifest.map((entry) => entry.evidenceId)).size !== manifest.length || manifest.reduce((sum, entry) => sum + entry.bytes, 0) > RESULT_LIMITS.totalEvidenceBytes) throw new ObjectiveStoreError("invalid_stored_evidence");
      if (results.data.some((entry) => entry.kind === "evidence" && !manifest.some((file) => file.evidenceId === entry.evidenceId && file.sha256 === entry.sha256 && file.bytes === entry.bytes && file.mediaType === entry.mediaType))) throw new ObjectiveStoreError("invalid_stored_evidence");
      if (!storedDecisionFieldsSchema.safeParse({ decisions: parsed.decisions ?? [] }).success) throw new ObjectiveStoreError("invalid_stored_decisions");
      if (parsed.consultations !== undefined && !storedConsultationsSchema.safeParse(parsed.consultations).success) throw new ObjectiveStoreError("invalid_stored_consultations");
      if (parsed.swarmReport !== undefined && !storedSwarmReportSchema.safeParse(parsed.swarmReport).success) throw new ObjectiveStoreError("invalid_stored_swarm_report");
      if (parsed.promotedAt !== undefined && (typeof parsed.promotedAt !== "number" || !Number.isFinite(parsed.promotedAt) || parsed.promotedAt < 0)) throw new ObjectiveStoreError("invalid_stored_board_time");
      // 후속 본문은 strict 로 검사하지 않는다. 옛 criteria 는 후보를 지우지 않고 키만 버린다. 목표 자신의 criteria 는 남긴다.
      dropLegacyFollowupCriteria(parsed);
      // 넘김은 어긋난 항목만 버린다 — 대상마다 마지막 하나.
      const holds = Array.isArray(parsed.personHolds) ? [...new Map(parsed.personHolds.filter((hold) => storedPersonHoldSchema.safeParse(hold).success).map((hold) => [hold.target, hold] as const)).values()] : [];
      return { ...parsed, decisionRequest: undefined, decisionRequestRevision: undefined, decisionDelivery: undefined, personHolds: holds, id: parsed.id, rank: Number.isFinite(parsed.rank) ? parsed.rank! : 0, note: typeof parsed.note === "string" ? parsed.note : "", missions: Array.isArray(parsed.missions) ? parsed.missions : [], results: results.data, evidence: manifest };
    }
  } catch (error) {
    if (error instanceof Error && (error.message === "objective_location_unavailable" || error.message === "objective_actor_owner_mismatch")) throw error;
    // 깨진 JSON 또는 results/evidence 필드는 원본을 격리한다.
  }
  quarantine(file);
  return null;
}

/**
 * tmp→rename 으로 한 자리를 바꾼다 — tmp 는 매번 새 이름으로 배타 생성(`O_EXCL`)해 이미 있는 자리를, 특히 밖을 가리키는
 * 심볼릭 링크를 따라가며 쓰지 않는다. rename 은 목표 자리의 링크를 따라가지 않고 그 자리 자신을 갈아 끼운다.
 */
function writeFileExclusive(file: string, data: Buffer): void {
  const tmp = `${file}.${process.pid}-${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 이미 없으면 그만 */ }
    throw error;
  }
}

function writeObjectiveAtomic(dir: string, objective: StoredObjective, node: ObjectiveRecord | null): void {
  fs.mkdirSync(dir, { recursive: true });
  writeFileExclusive(containedFile(dir, OBJECTIVE_FILE), Buffer.from(`${JSON.stringify(documentFromBoard(compact(objective), node ? documentFromObjective(node) : undefined), null, 2)}\n`, "utf8"));
}

/** 구성원 기동 기록은 읽을 때 모양을 확인한다 — 어긋난 값은 없는 것으로 보고 화면에 싣지 않는다. */
const shortText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
/** 저장된 구성원 실패 — 모양이 어긋난 옛 값은 없는 것으로 읽는다. */
function storedFailure(value: StoredMember["failure"]): ObjectiveMemberFailure | undefined {
  return value && typeof value === "object" && typeof value.error === "string" && Number.isInteger(value.consecutiveFailures) && value.consecutiveFailures > 0 ? value : undefined;
}
function storedUnreported(value: StoredMember["unreported"]): ObjectiveMemberUnreported | undefined {
  return value && typeof value === "object" && Number.isFinite(value.at) && (value.reason === null || typeof value.reason === "object") ? value : undefined;
}
/** 보고 경로 없음 — 광고 목록을 알고, 그 목록에 역할 서버의 보고 도구(message)가 없을 때만. 목록을 모르면(미기동·init 전) 판정하지 않는다. */
export function lacksReportTool(tools: readonly string[] | null): boolean {
  return tools !== null && !tools.some((tool) => REPORT_TOOLS.has(tool));
}
/** 구성원이 지휘관에게 보고하는 도구 — 역할 서버별 MCP 도구 이름. SendMessage는 목표 세션에 광고하지 않는다. */
export const REPORT_TOOLS: ReadonlySet<string> = new Set(["mcp__fleet-commander__member_message", "mcp__fleet-member__message_commander"]);
function storedTurn(value: StoredMember["settledTurn"]): SettledTurn | undefined {
  return value && typeof value === "object" && Number.isFinite(value.revision) && (value.generation === undefined || typeof value.generation === "string") ? value : undefined;
}
function storedNext(value: StoredMember["next"]): MemberNext | null {
  if (!value || typeof value !== "object" || !shortText(value.model, 128) || !value.from || typeof value.from !== "object") return null;
  // 「다음 재개」 시절의 표식(reservedWhile·reservedGeneration)은 더 뜻이 없다 — 읽을 때 버린다.
  const { reservedWhile: _while, reservedGeneration: _generation, ...rest } = value as MemberNext & { reservedWhile?: unknown; reservedGeneration?: unknown };
  // 예약 모델만 접는다. from은 예약 당시의 실행값이라 원문을 둔다.
  const cause = value.cause && typeof value.cause === "object" && typeof value.cause.message === "string"
    ? { message: value.cause.message, ...(typeof value.cause.name === "string" ? { name: value.cause.name } : {}), ...(typeof value.cause.code === "string" ? { code: value.cause.code } : {}),
      ...(typeof value.cause.errorClass === "string" ? { errorClass: value.cause.errorClass } : {}), ...(typeof value.cause.exitCode === "number" ? { exitCode: value.cause.exitCode } : {}), ...(typeof value.cause.signal === "string" ? { signal: value.cause.signal } : {}) } : undefined;
  return { ...rest, model: canonicalModelId(rest.model), ...(shortText(value.effort, 32) ? {} : { effort: undefined }), ...(shortText(value.failed, 64) ? {} : { failed: undefined }), cause: shortText(value.failed, 64) ? cause : undefined, ...(value.held === "host" || value.held === "plugin" ? {} : { held: undefined }) };
}

function canonicalStoredLaunch(launch: { readonly mode?: string; readonly model?: string; readonly effort?: string } | null | undefined): MemberLaunch | undefined {
  // 모델이 아닌 옛 저장(라우팅 등)은 선택 없음으로 접는다. 디스크를 다시 쓰지 않는다.
  if (!launch || launch.mode !== "model" || typeof launch.model !== "string" || launch.model.length === 0) return undefined;
  const model = canonicalModelId(launch.model);
  const effort = typeof launch.effort === "string" ? launch.effort : undefined;
  return { mode: "model", model, ...(effort !== undefined ? { effort } : {}) };
}

function canonicalStoredNext(next: MemberNext | null | undefined): MemberNext | null | undefined {
  if (!next) return next;
  const model = canonicalModelId(next.model);
  return model === next.model ? next : { ...next, model };
}

/** 기본값·빈 값은 쓰지 않는다 — 저장 모양에는 뜻이 있는 값만 남는다. */
function compact(objective: StoredObjective): StoredObjective {
  const out: Record<string, unknown> = { ...objective };
  for (const key of ["note", "planRequest", "dueDate", "addedBy", "followupHistory", "origin", "removed"] as const) if (!out[key]) delete out[key];
  if (!objective.merged?.length) delete out.merged;
  if (!objective.actions?.length) delete out.actions;
  else out.actions = objective.actions.slice(-MAX_OBJECTIVE_ACTIONS);
  if (!objective.steerNotices?.length) delete out.steerNotices;
  else out.steerNotices = objective.steerNotices.slice(-MAX_STEER_NOTICES);
  if (!objective.messages?.length) delete out.messages;
  else out.messages = objective.messages.slice(-400);
  if (!objective.channelTold?.length) delete out.channelTold;
  if (!objective.followups?.length) delete out.followups;
  if (!objective.followupBatches?.length) delete out.followupBatches;
  for (const key of ["planning", "criteriaOpen", "today", "commenced"] as const) if (out[key] !== true) delete out[key];
  if (typeof objective.enlisted !== "boolean") delete out.enlisted;
  // 옛 판의 라우팅 표시 — 읽지 않고 다음 저장 때 지운다.
  for (const key of ["routingConfirm", "commanderRouting", "commanderRouted"]) delete (out as Record<string, unknown>)[key];
  if (!(objective.attachments?.length)) delete out.attachments;
  if (!objective.results?.length) delete out.results;
  if (!objective.evidence?.length) delete out.evidence;
  if (!(objective.criteria?.length)) delete out.criteria;
  if (!(objective.criteriaProposals?.length)) delete out.criteriaProposals;
  // 옛 구성원의 생성자(by)는 나중의 모델 칩 편집을 증명하지 못한다 — 출처 없는 선택은 사람의 것으로 보존한다.
  if (!objective.members?.length) delete out.members;
  else out.members = objective.members.map((member) => ({ id: member.id, role: member.role, by: member.by, launchBy: member.launchBy ?? "human",
    ...(member.brief ? { brief: member.brief } : {}), ...(member.launch ? { launch: member.launch } : {}),
    ...(member.next ? { next: member.next } : {}),
    // 구성원 수명 상태 — 재시작 뒤에도 실패·무보고 표시와 통지 중복 방지가 이어지도록 남긴다(메시지 본문은 싣지 않는다).
    ...(member.failure ? { failure: member.failure } : {}), ...(member.unreported ? { unreported: member.unreported } : {}),
    ...(member.settledTurn ? { settledTurn: member.settledTurn } : {}), ...(member.deliveredAt !== undefined ? { deliveredAt: member.deliveredAt } : {}),
    ...(member.dispatchedAt !== undefined ? { dispatchedAt: member.dispatchedAt } : {}), ...(member.receivedAt !== undefined ? { receivedAt: member.receivedAt } : {}),
    ...(member.unreportedNoticeFor !== undefined ? { unreportedNoticeFor: member.unreportedNoticeFor } : {}) }));
  if (!objective.edited) delete out.edited;
  if (!objective.commanderNext) delete out.commanderNext;
  if (!objective.done) delete out.done;
  if (!objective.handoff) delete out.handoff;
  if (!objective.decisionRequest) delete out.decisionRequest;
  if (!objective.decisionRequestRevision) delete out.decisionRequestRevision;
  if (!objective.consultations?.length) delete out.consultations;
  if (!objective.decisionDelivery) delete out.decisionDelivery;
  if (!objective.decisions?.length) delete out.decisions;
  if (!objective.personHolds?.length) delete out.personHolds;
  out.missions = objective.missions.map((mission) => {
    const next: Record<string, unknown> = { ...mission };
    if (mission.done !== true) delete next.done;
    if (!mission.member) delete next.member;
    if (!mission.records?.length) { delete next.records; delete next.seen; }
    else if (!mission.seen) delete next.seen;
    next.prerequisites = mission.prerequisites.map((edge) => (edge.why ? edge : { id: edge.id }));
    return next;
  });
  if (objective.missions.length === 0) delete out.missions;
  return out as unknown as StoredObjective;
}

export function createObjectiveStore(options: ObjectiveStoreOptions): ObjectiveStore {
  // 기록의 참조는 읽기 전용 describe로 푼다. 화면 조회가 Core access를 호출하지 않는다.
  const sessionRecord = (id: string): ObjectiveRecord | null => options.objectiveRecords.describe
    ? options.objectiveRecords.describe(id)?.objectiveRecord ?? null
    : options.objectiveRecords.get(id);
  const now = options.now ?? (() => Date.now());
  /** 디스크에 남은 결정 요청은 다음 쓰기에서 지운다. 이미 남은 결정은 그대로 둔다. */
  const withoutDecisionRequest = (stored: StoredObjective): StoredObjective => (
    !stored.decisionRequest && !stored.decisionDelivery && !stored.decisionRequestRevision ? stored : { ...stored, decisionRequest: undefined, decisionDelivery: undefined, decisionRequestRevision: undefined }
  );
  /** 넘긴 항목이 서 있는지 보는 사실 — 저장 레코드에서. */
  const holdSubject = (stored: StoredObjective): HoldSubject => ({ criteriaProposals: stored.criteriaProposals ?? [], awaitingReview: awaitingReview(stored), done: stored.done, followups: stored.followups ?? [] });
  /** 사람의 처리 없이 항목이 사라진 넘김을 거둔다 — 그 항목을 사라지게 한 쓰기와 같은 쓰기에서. 끝난 넘김은 남는다. */
  const withLiveHolds = (stored: StoredObjective): StoredObjective => {
    const holds = stored.personHolds;
    if (!holds?.length) return stored;
    const subject = holdSubject(stored);
    const kept = holds.filter((hold) => hold.settled || heldItemStands(subject, hold));
    return kept.length === holds.length ? stored : { ...stored, personHolds: kept };
  };
  const holdOf = (stored: StoredObjective, target: PersonHoldTarget): StoredPersonHold | null => {
    const hold = stored.personHolds?.find((entry) => entry.target === target);
    return hold && !hold.settled && heldItemStands(holdSubject(stored), hold) ? hold : null;
  };
  const withHold = (stored: StoredObjective, hold: StoredPersonHold): StoredObjective => ({ ...stored, personHolds: [...(stored.personHolds ?? []).filter((entry) => entry.target !== hold.target), hold] });
  /** Theater 마다 목표 id → 레코드. 폴더를 처음 볼 때 한 번 읽어 올리고, 그 뒤로는 이 캐시가 저장소의 모양이다. */
  const cache = new Map<string, Map<string, StoredObjective>>();

  const dirFor = (commodoreId: string): string => {
    options.storage?.assertMutable?.(commodoreId);
    const dir = options.dirOf(commodoreId);
    if (!dir) throw new ObjectiveStoreError("objective_owner_unavailable");
    return dir;
  };
  /**
   * 이 목표의 디렉터리 — 어휘 검사를 지난 한 칸을 목표 폴더에 붙이고, 해석한 실경로가 그 폴더 안인지까지 확인한다
   * (심볼릭 링크로 밖을 가리키는 자리를 쓰지 않는다).
   */
  const objectiveDir = (commodoreId: string, objectiveId: string): string => {
    const root = dirFor(commodoreId);
    const dir = path.resolve(root, dirSegment(objectiveId));
    if (path.dirname(dir) !== path.resolve(root) || !inside(realOf(root), realOf(dir))) throw new ObjectiveStoreError("unsafe_path");
    return dir;
  };
  const readAll = (dir: string, commodoreId: string): Map<string, StoredObjective> => {
    const objectives = new Map<string, StoredObjective>();
    if (options.storage) {
      for (const board of options.storage.list(commodoreId)) {
        const stored = readObjective(path.join(dir, dirSegment(board.id)), dirSegment(board.id), commodoreId, board);
        if (stored) objectives.set(stored.id, { ...stored, commodoreId });
      }
      return objectives;
    }
    let entries: fs.Dirent[];
    // 아직 없는 폴더만 빈 보드다 — 권한·입출력 오류를 빈 보드로 캐시하면 그 뒤의 편집이 남아 있는 파일을 덮어쓴다.
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return objectives; throw error; }
    for (const entry of entries) {
      // 목표는 디렉터리다 — 파일과 (밖을 가리킬 수 있는) 심볼릭 링크는 목표가 아니다.
      if (!entry.isDirectory()) continue;
      const stored = readObjective(path.join(dir, entry.name), entry.name, commodoreId, undefined, options.documentContext?.(commodoreId));
      if (stored) objectives.set(stored.id, { ...stored, commodoreId });
    }
    return objectives;
  };
  const load = (commodoreId: string): Map<string, StoredObjective> => {
    let objectives = cache.get(commodoreId);
    if (!objectives) {
      const dir = options.dirOf(commodoreId);
      // 폴더를 풀 수 없는 Theater 는 빈 보드로 보이되 캐시하지 않는다 — 빈 목록을 붙들어 두면 폴더가 돌아온 뒤에도
      // 저장된 목표가 보이지 않는다. 쓰기는 dirFor 가 objective_owner_unavailable 로 막는다.
      if (!dir) return new Map();
      objectives = readAll(dir, commodoreId);
      cache.set(commodoreId, objectives);
    }
    return objectives;
  };
  /**
   * 새 저장 목표의 자리 — 저장된 자리 가운데 가장 아래에서 한 걸음 더, 그리고 언제나 양수다. 레코드 없는 목표의 가상
   * 자리는 음수이므로 아무도 옮기지 않은 보드에서는 저장 목표가 그 아래에 모인다.
   */
  const bottomRank = (commodoreId: string): number => {
    let bottom = 0;
    for (const entry of load(commodoreId).values()) if (entry.rank > bottom) bottom = entry.rank;
    return bottom + RANK_STEP;
  };
  const commodoreIds = (): readonly string[] => [...new Set([...options.objectiveRecords.list().map((node) => node.commodoreId), ...cache.keys(), ...(options.commodoreIds?.() ?? [])])];
  /** 첨부 한 자리 — 목표 디렉터리 안인지까지 확인한다(`attachments` 나 그 안의 파일이 링크로 밖을 가리키면 거절). */
  const fileOf = (commodoreId: string, objectiveId: string, attachment: Pick<ObjectiveAttachment, "id" | "type">) =>
    containedFile(objectiveDir(commodoreId, objectiveId), path.join("attachments", `${dirSegment(attachment.id)}.${ATTACHMENT_TYPES[attachment.type]}`));

  const evidenceDir = (commodoreId: string, objectiveId: string) => {
    const dir = objectiveDir(commodoreId, objectiveId);
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) throw new ObjectiveStoreError("unsafe_path");
    const evidence = containedFile(dir, "evidence");
    if (fs.existsSync(evidence) && (!fs.lstatSync(evidence).isDirectory() || fs.lstatSync(evidence).isSymbolicLink())) throw new ObjectiveStoreError("unsafe_path");
    return evidence;
  };
  const evidenceFile = (commodoreId: string, objectiveId: string, file: EvidenceMetadata) => {
    const candidate = containedFile(evidenceDir(commodoreId, objectiveId), `${dirSegment(file.evidenceId)}.${EVIDENCE_EXTENSIONS[file.mediaType]}`);
    if (fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) throw new ObjectiveStoreError("unsafe_path");
    return candidate;
  };

  const sealedVideos = (stored: StoredObjective): readonly SealedVideo[] => (stored.criteria ?? []).flatMap((entry) => entry.seal?.videos ?? []);
  const videoFile = (commodoreId: string, objectiveId: string, video: Pick<SealedVideo, "id" | "mediaType">) => {
    const candidate = containedFile(evidenceDir(commodoreId, objectiveId), `${dirSegment(video.id)}.${VIDEO_EXTENSIONS[video.mediaType]}`);
    if (fs.existsSync(candidate) && fs.lstatSync(candidate).isSymbolicLink()) throw new ObjectiveStoreError("unsafe_path");
    return candidate;
  };

  /** 화면 모양 — 저장 레코드와 지휘관 Objective 을 합친다. 담당 세션 이름은 담당 Objective 에서. */
  const project = (stored: StoredObjective, node: ObjectiveRecord | null): Objective => {
    const pending = pendingPreset(stored);
    if (!node && !pending) throw new ObjectiveStoreError("unknown_objective");
    const launch = node ? readObjectiveLaunch(node) : { sessionName: pending!.sessionName, model: pending!.model, effort: pending!.effort, started: false };
    const addedBy = typeof stored.addedBy === "string" ? { objectiveId: stored.addedBy, title: sessionRecord(stored.addedBy)?.title ?? null } : stored.addedBy ?? null;
    const projectNext = (sessionId: string, raw: MemberNext | undefined, hasNode: boolean): ObjectiveLaunchNext | null => {
      // 실행값은 세션 좌표 하나다 — 턴 뒤 예약은 그 좌표를 고치지 않고, 「다음 재개」 시절의 옛 기록(held 없음)은 이미 그 좌표가 됐다.
      const saved = hasNode ? storedNext(raw) : null;
      if (!saved) return null;
      const legacy = !saved.failed && !saved.held;
      // 호스트가 든 턴 뒤 예약은 호스트 좌표를 다시 읽어 아직·적용됨·적용되지 않음을 가른다(저장은 감시자가 한다). 호스트 좌표가 없으면
      // 그새 잠들었거나 터미널로 바뀌었다 — 감시자가 지금 상태에 맞게 다시 걸 때까지 아직이다.
      const host = !saved.failed && saved.held === "host" ? options.coordinates?.(sessionId) ?? null : null;
      const held = host ? heldNextOutcome(saved, host) : null;
      const applied = legacy || held === "applied";
      const resolved = applied ? null : held === "not_applied" ? { ...saved, ...notAppliedFailure(saved, host!) } : saved;
      return resolved ? { model: resolved.model, ...(resolved.effort ? { effort: resolved.effort } : {}), failed: resolved.failed ?? null, ...(resolved.failed && resolved.cause ? { cause: resolved.cause } : {}) } : null;
    };
    // 실행 중 표시는 이 프로세스의 세션이 말할 때만 믿는다. Console 이 죽으며 남긴 실행 중은 모르는 상태다.
    const projectSubagents = (sessionId: string, record: Record<string, unknown> | null | undefined): { readonly subagents?: ObjectiveSubagents } => {
      const calls = readSubagentCalls(record);
      if (!calls) return {};
      const live = calls.recent.some((call) => call.state === "running") && options.observe?.(sessionId)?.generation !== undefined;
      const shown = calls.recent.map(({ at, label, agent, state }) => ({ at, ...(label ? { label } : {}), ...(agent ? { agent } : {}), ...(state && (state !== "running" || live) ? { state } : {}) }));
      // 도는 것을 앞에, 그다음은 최근 순서로 몇 건만 싣는다. 나머지는 수로 읽는다.
      shown.reverse().sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || b.at - a.at);
      return { subagents: { total: calls.total, shown: shown.slice(0, SHOWN_SUBAGENTS) } };
    };
    const members = (stored.members ?? []).map((member) => {
      const memberNode = node?.sessions?.find((child) => child.id === member.id);
      const preset = memberNode ? readObjectiveLaunch(memberNode) : null;
      const next = projectNext(member.id, member.next, !!memberNode);
      const memberOutcome = options.observe ? deriveFailedOutcome(options.observe(member.id)) : undefined;
      return { id: member.id, role: member.role, by: member.by, ...(member.brief ? { brief: member.brief } : {}), ...(member.proposal ? { proposal: member.proposal } : {}),
        launch: canonicalStoredLaunch(member.launch) ?? null,
        sessionName: preset?.sessionName ?? null, ...(preset?.model ? { model: canonicalModelId(preset.model) } : {}), ...(preset?.effort ? { effort: preset.effort } : {}),
        switchesLive: options.liveSwitch === true,
        next,
        ...(memberOutcome ? { outcome: memberOutcome } : {}),
        ...projectSubagents(member.id, memberNode),
        ...(storedFailure(member.failure) ? { failure: member.failure! } : {}),
        ...(storedUnreported(member.unreported) ? { unreported: member.unreported! } : {}),
        ...(memberNode && lacksReportTool(options.advertisedTools?.(member.id) ?? null) ? { noReportTool: true as const } : {}) };
    });
    const byMember = new Map(members.map((member) => [member.id, member]));
    const recorded = hasBoardRecord(load(node?.commodoreId ?? pending!.commodoreId).get(stored.id));
    // 단계 기록이 생기기 전의 옛 레코드 — 개시 여부는 기동 흔적으로 읽는다. 에이전트 Objective 은 레코드가 있든 없든 모두 목표다.
    const legacy = recorded && !pending && typeof stored.enlisted !== "boolean";
    const commanderOutcome = options.observe ? deriveFailedOutcome(options.observe(stored.id)) : undefined;
    const commanderNext = projectNext(stored.id, stored.commanderNext, node !== null);
    return {
      archived: options.objectiveRecords.describe?.(stored.id)?.location === "archived",
      hasSession: node !== null,
      id: stored.id,
      commodoreId: node?.commodoreId ?? pending!.commodoreId,
      theaterId: stored.theaterIdExplicit && stored.theaterId ? stored.theaterId : (node?.theaterId ?? pending!.theaterId),
      title: node?.title ?? pending!.title,
      createdAt: node?.ts.createdAt ?? pending!.createdAt,
      commander: { sessionName: launch.sessionName, ...(launch.model ? { model: canonicalModelId(launch.model) } : {}), ...(launch.effort ? { effort: launch.effort } : {}), started: launch.started, ...(commanderOutcome ? { outcome: commanderOutcome } : {}), ...(commanderNext ? { next: commanderNext } : {}), ...projectSubagents(stored.id, node) },
      note: stored.note,
      attachments: stored.attachments ?? [],
      results: stored.results ?? [],
      ...(stored.planRequest ? { planRequest: stored.planRequest, planRequestBy: stored.planRequestBy ?? "human" } : {}),
      planning: stored.planning === true,
      criteriaOpen: stored.criteriaOpen === true,
      ...(stored.edited ? { edited: stored.edited } : {}),
      dueDate: stored.dueDate ?? null,
      today: stored.today === true,
      addedBy,
      requestSource: stored.requestSource ?? null,
      executionMode: isExecutionMode(stored.executionMode) ? stored.executionMode : "members",
      done: stored.done ? { ...stored.done, by: stored.done.by ?? "human" } : null,
      actions: (stored.actions ?? []).map((entry) => entry.handoff ? { ...entry, handoff: { by: entry.handoff.by, at: entry.handoff.at } } : entry),
      memberHistory: stored.memberHistory ?? [],
      actionCounts: stored.actionCounts ?? {},
      boardUpdatedAt: stored.boardUpdatedAt ?? node?.ts.createdAt ?? pending!.createdAt,
      stoppedAt: stored.stoppedAt ?? null,
      awaitingHandoff: awaitingHandoff(stored),
      awaitingReview: awaitingReview(stored),
      handoff: stored.handoff ? { by: stored.handoff.by, at: stored.handoff.at } : null,
      ...(stored.swarmReport ? { swarmReport: { ...stored.swarmReport, summary: [...stored.swarmReport.summary], files: [...stored.swarmReport.files] } } : {}),
      ...(stored.promotedAt !== undefined ? { promotedAt: stored.promotedAt } : {}),
      extensions: (stored.extensions ?? []).map((round) => ({ ...round, by: round.by ?? "human", previousHandoff: round.previousHandoff ? { by: round.previousHandoff.by, at: round.previousHandoff.at } : null })),
      extensionActive: stored.extensionActive === true,
      criteria: (stored.criteria ?? []).map((criterion) => ({ ...criterion })),
      criteriaProposals: (stored.criteriaProposals ?? []).map((proposal) => ({ ...proposal })),
      members,
      followups: (stored.followups ?? []).map((candidate) => ({
        id: candidate.id, rev: candidate.rev, state: candidate.state, title: candidate.title, summary: candidate.summary, userImpact: candidate.userImpact, fromMission: candidate.fromMission,
        brief: candidate.brief, evidence: candidate.evidence.map(evidenceView),
        at: candidate.at, updatedAt: candidate.updatedAt, batchId: candidate.batchId ?? null,
        discarded: candidate.state === "discarded" ? { at: candidate.discardedAt ?? candidate.updatedAt, by: candidate.discardedBy ?? "human" } : null,
      })),
      followupBatches: (stored.followupBatches ?? []).map((batch) => ({
        id: batch.id, at: batch.at, by: batch.by ?? "human",
        items: batch.items.map((entry) => ({
          candidateId: entry.candidateId, rev: entry.rev,
          snapshot: { title: entry.snapshot.title, summary: entry.snapshot.summary, userImpact: entry.snapshot.userImpact, fromMission: entry.snapshot.fromMission, brief: entry.snapshot.brief, evidence: entry.snapshot.evidence.map(evidenceView) },
          // 만든 뒤 사람이 지운 후속은 보기 시점에 「삭제됨」 — 저장은 created 그대로라 복원하면 돌아오고 누계·멱등성은 그대로다.
          state: entry.state === "created" && entry.objectiveId && !sessionRecord(entry.objectiveId) && !((created) => created?.pending && !created.removed)(load(node?.commodoreId ?? pending!.commodoreId).get(entry.objectiveId)) ? "deleted" as const : entry.state, objectiveId: entry.objectiveId ?? null, error: entry.error ?? null, attempts: entry.attempts, settledAt: entry.settledAt ?? null,
        })),
      })),
      followupHistory: stored.followupHistory ?? null,
      origin: stored.origin ? { objectiveId: stored.origin.objectiveId, title: sessionRecord(stored.origin.objectiveId)?.title ?? load(node?.commodoreId ?? pending!.commodoreId).get(stored.origin.objectiveId)?.title ?? null, candidateId: stored.origin.candidateId, userImpact: stored.origin.userImpact, evidence: stored.origin.evidence.map(evidenceView) } : null,
      consultations: (stored.consultations ?? []).map((entry) => ({
        id: entry.id, question: entry.question, at: entry.at, by: entry.by,
        ...(entry.missionId ? { missionId: entry.missionId } : {}),
        ...(entry.reply ? { reply: entry.reply } : {}),
        ...(entry.delivery ? { delivery: entry.delivery.state } : {}),
      })),
      decisions: (stored.decisions ?? []).map((decision) => ({ ...decision, by: decision.by ?? "human" })),
      personHolds: (stored.personHolds ?? []).map((hold) => ({ target: hold.target, requestId: hold.requestId ?? null, reason: hold.reason, at: hold.at, by: hold.by, settled: hold.settled ?? null })),
      recorded,
      removed: stored.removed ? { at: stored.removed.at, expiresAt: stored.removed.at + REMOVED_RETENTION_MS,
        by: stored.removed.by ? tidiedBy(stored.removed.by, stored.removed.byTitle) : null,
        reason: stored.removed.reason ?? null,
        mergedInto: stored.removed.mergedInto ? { id: stored.removed.mergedInto, title: sessionRecord(stored.removed.mergedInto)?.title ?? load(node?.commodoreId ?? pending!.commodoreId).get(stored.removed.mergedInto)?.title ?? null } : null } : null,
      merged: (stored.merged ?? []).map((entry) => ({ sourceId: entry.sourceId, title: entry.title, at: entry.at, by: tidiedBy(entry.by, entry.byTitle), criteriaIds: [...entry.criteriaIds],
        restorable: load(node?.commodoreId ?? pending!.commodoreId).get(entry.sourceId)?.removed?.mergedInto === stored.id })),
      commenced: stored.commenced === true || (legacy && launch.started && stored.planning !== true),
      ...(stored.commencedBy ? { commencedBy: stored.commencedBy } : {}),
      missions: stored.missions.map((mission) => {
        const member = mission.member ? byMember.get(mission.member) : null;
        return {
          id: mission.id,
          ...(mission.title ? { title: mission.title } : {}),
          text: mission.text,
          done: mission.done === true,
          prerequisites: mission.prerequisites.map((edge) => edge.id),
          why: Object.fromEntries(mission.prerequisites.flatMap((edge) => (edge.why ? [[edge.id, edge.why]] : []))),
          member: member?.id ?? null,
          ...(mission.memberBy ? { memberBy: mission.memberBy } : {}),
          ...(mission.assignmentTs !== undefined ? { assignmentTs: mission.assignmentTs } : {}),
          ...(mission.unplaced ? { unplaced: true as const } : {}),
          ...(mission.by ? { by: mission.by } : {}),
          objectiveId: member && options.objectiveRecords.get(member.id) ? member.id : null,
          sessionName: member?.sessionName ?? null,
          ...(member?.launch && member.model ? { model: canonicalModelId(member.model) } : {}),
          ...(member?.launch && member.effort ? { effort: member.effort } : {}),
          records: (mission.records ?? []).map((record, index) => ({ ...record, kind: index === 0 ? "done" as const : "redone" as const })),
          seen: mission.seen ?? 0,
          ...((dispatch) => (dispatch ? { dispatch } : {}))(missionDispatch(mission.assignmentTs, member ? stored.members?.find((entry) => entry.id === member.id) : undefined)),
        };
      }),
    };
  };
  /**
   * 에이전트가 정리할 수 없는 이유 — 기동 전 보드 목표만 받는다. Objective 이 있는 목표는 이미 누군가 일한 자리이고,
   * 완료했거나 이미 지운 목표는 정리할 것이 없다. 받을 수 있으면 null.
   */
  const tidyRefusal = (objectiveId: string): string | null => {
    let found: ReturnType<typeof locate>;
    try { found = locate(objectiveId); } catch { return "unknown_objective"; }
    if (!found.stored.pending) return "has_objectiveRecord";
    if (found.stored.done) return "objective_done";
    if (found.stored.removed) return "objective_removed";
    return null;
  };
  const tidiedBy = (id: string, byTitle: string | undefined) => ({ objectiveId: id, title: sessionRecord(id)?.title ?? byTitle ?? null, ...(id.startsWith(COMMODORE_TIDY_PREFIX) ? { commodore: true as const } : {}) });
  /** 담당 Objective — 목표가 아니라 목표의 임무를 맡은 세션이다. */
  const memberIds = (objectives: Iterable<StoredObjective>): ReadonlySet<string> => new Set([...objectives].flatMap((entry) => (entry.members ?? []).map((member) => member.id)));
  /** 목표가 되는 Objective 인가 — 이 Theater 의 에이전트 Objective 이고 다른 목표의 담당이 아니다. */
  const objectiveNode = (commodoreId: string, objectiveId: string): ObjectiveRecord | null => {
    const node = sessionRecord(objectiveId);
    if (!node || node.commodoreId !== commodoreId) return null;
    return memberIds(load(commodoreId).values()).has(objectiveId) ? null : node;
  };
  /** 지휘관 Objective 또는 기동 전 pending 레코드가 있을 때 화면에 선다. */
  const view = (commodoreId: string, stored: StoredObjective): Objective | null => {
    const node = objectiveNode(commodoreId, stored.id);
    return node || stored.pending ? project(stored, node) : null;
  };
  /**
   * 보드 순서 — 레코드가 있든 없든 한 줄이다. 자리는 rank(레코드 없는 목표는 가상 자리) 오름차순, 동률은 만든 시각,
   * 그다음 id 로 가른다. 지휘관 Objective 도 pending 도 없는 레코드(삭제 유예 중)는 보이지 않는다.
   */
  type BoardEntry = { readonly stored: StoredObjective; readonly node: ObjectiveRecord | null; readonly bare: boolean; readonly rank: number };
  const visible = (commodoreId: string, includeArchived = false): readonly BoardEntry[] => {
    const objectives = load(commodoreId);
    const members = memberIds(objectives.values());
    const references = new Map(options.objectiveRecords.list().map((node) => [node.id, node]));
    const pending: BoardEntry[] = [];
    for (const stored of objectives.values()) {
      const node = sessionRecord(stored.id);
      if (node) references.set(node.id, node);
      // 같은 보드 조회 안에서 이미 읽은 세션과 담당 목록으로 기동 전 목표를 판별한다.
      if (stored.pending && stored.commodoreId === commodoreId && (includeArchived || !stored.removed)
        && (node?.commodoreId !== commodoreId || members.has(stored.id))) {
        pending.push({ stored, node: null, bare: false, rank: stored.rank });
      }
    }
    const present = [...references.values()]
      .filter((node) => node.commodoreId === commodoreId && !members.has(node.id)
        && (includeArchived || (options.objectiveRecords.describe?.(node.id)?.location !== "archived" && !objectives.get(node.id)?.removed)))
      .map((node) => {
        const stored = objectives.get(node.id);
        return { stored: stored ?? bareRecord(node.id), node, bare: !stored, rank: stored ? stored.rank : virtualRank(node) };
      });
    return [...present, ...pending].sort((a, b) => a.rank - b.rank || (a.node?.ts.createdAt ?? a.stored.ts?.createdAt ?? 0) - (b.node?.ts.createdAt ?? b.stored.ts?.createdAt ?? 0) || a.stored.id.localeCompare(b.stored.id));
  };
  /** 방송에 싣는 보드 줄 — 화면이 서버의 순서를 그대로 따를 수 있게 보이는 목표 전부를 싣는다. */
  const boardOrder = (commodoreId: string): readonly string[] => visible(commodoreId).map((entry) => entry.stored.id);

  /** 목표 하나 — 레코드가 없으면(따로 만든 Objective) 빈 목표이고 `recorded` 는 false 다. */
  const locate = (objectiveId: string): { commodoreId: string; recorded: boolean; stored: StoredObjective; node: ObjectiveRecord | null } => {
    const found = sessionRecord(objectiveId);
    const node = found ? objectiveNode(found.commodoreId, objectiveId) : null;
    const commodoreId = commodoreIds().find((id) => load(id).get(objectiveId)?.pending) ?? node?.commodoreId;
    if (!commodoreId) throw new ObjectiveStoreError("unknown_objective");
    const stored = load(commodoreId).get(objectiveId);
    return { commodoreId, recorded: !!stored, stored: stored ?? bareRecord(objectiveId), node: node?.commodoreId === commodoreId ? node : null };
  };

  /** 자리가 바뀐 뒤의 방송 — 지금 캐시가 말하는 줄을 그대로 실어 화면이 서버와 같은 순서를 본다. */
  const announce = (commodoreId: string, stored: StoredObjective): Objective | null => {
    const objective = view(commodoreId, stored);
    if (objective) options.emit({ op: "upsert", commodoreId, objectiveId: objective.id, objective, order: boardOrder(commodoreId) });
    return objective;
  };

  /** 쓰기 한 곳 — 그 목표의 파일 한 건이 성공한 뒤에 캐시를 갈고, 마지막에 방송한다. */
  const commit = (commodoreId: string, changed: StoredObjective, reordered = false, touch = true, source?: "pr-observation"): Objective | null => {
    const previousMembers = load(commodoreId).get(changed.id)?.members ?? [];
    const nextMembers = changed.members ?? [];
    const joined = nextMembers.flatMap((member, index) => previousMembers.some((old) => old.id === member.id) ? []
      : [{ id: randomUUID(), at: now(), kind: "joined" as const, memberId: member.id, name: member.role, number: index + 1 }]);
    const left = previousMembers.flatMap((member, index) => nextMembers.some((next) => next.id === member.id) ? []
      : [{ id: randomUUID(), at: now(), kind: "left" as const, memberId: member.id, name: member.role, number: index + 1 }]);
    if (joined.length || left.length) changed = { ...changed, memberHistory: [...(changed.memberHistory ?? []), ...left, ...joined].slice(-MAX_OBJECTIVE_ACTIONS) };
    if (touch) changed = { ...changed, boardUpdatedAt: now() };
    if (options.storage) options.storage.save(commodoreId, compact(changed));
    else writeObjectiveAtomic(objectiveDir(commodoreId, changed.id), changed, sessionRecord(changed.id));
    load(commodoreId).set(changed.id, changed);
    if (reordered) return announce(commodoreId, changed);
    const objective = view(commodoreId, changed);
    if (objective) options.emit({ op: "upsert", commodoreId, objectiveId: objective.id, objective }, source);
    return objective;
  };

  /**
   * 자문 알림 상태만 바꾼다. 이 store의 캐시를 동기적으로 바꾸고, 저장이 된 뒤에만 캐시를 갱신한다.
   * 일반 읽기는 이 상태를 정산하지 않는다.
   */
  const transitionConsultation = (objectiveId: string, consultId: string, from: "pending" | "sending" | "submitted" | "uncertain", to: "pending" | "sending" | "submitted" | "uncertain"): boolean => {
    const located = locate(objectiveId);
    if (!located.recorded) return false;
    let changed = false;
    const consultations = (located.stored.consultations ?? []).map((entry) => {
      if (consultId !== "*" && entry.id !== consultId) return entry;
      if (entry.delivery?.state !== from) return entry;
      changed = true;
      return { ...entry, delivery: { state: to, at: now() } };
    });
    if (!changed) return false;
    commit(located.commodoreId, { ...located.stored, consultations });
    return true;
  };

  const action = (stored: StoredObjective, by: ObjectiveActor, kind: ObjectiveAction["kind"], details: Pick<ObjectiveAction, "targetId" | "proposal" | "kinds" | "handoff"> = {}): StoredObjective => ({
    ...stored,
    actions: [...(stored.actions ?? []), { id: randomUUID(), at: now(), by, kind, ...details }].slice(-MAX_OBJECTIVE_ACTIONS),
    actionCounts: { ...stored.actionCounts, [kind]: (stored.actionCounts?.[kind] ?? 0) + 1 },
  });

  const editedStored = (stored: StoredObjective, kinds: readonly ObjectiveEditKind[], by: ObjectiveActor): StoredObjective => {
    const next = withoutDecisionRequest(stored);
    const merged = [...new Set([...(stored.edited?.kinds ?? []), ...kinds])];
    const actors = stored.edited ? stored.edited.actors ?? ["human" as const] : [];
    // 같은 사령관의 근거가 달라도 편집자 목록에는 한 번만 남긴다.
    const editor: ObjectiveActor = typeof by === "object" && by.kind === "commodore" ? { kind: "commodore", commodoreId: by.commodoreId } : by;
    const sameActor = actors.some((actor) => JSON.stringify(actor) === JSON.stringify(editor));
    return { ...action(next, by, "edit", { kinds }), edited: { at: now(), kinds: merged, actors: sameActor ? actors : [...actors, editor] } };
  };

  /** 전부 검사한 뒤 이진을 준비한다. 어느 쓰기라도 실패하면 이번 묶음만 거두고 옛 레코드는 보존한다. */
  const withAttachmentFiles = <T>(commodoreId: string, objectiveId: string, existing: readonly ObjectiveAttachment[], inputs: readonly BriefAttachmentInput[], save: (attachments: readonly ObjectiveAttachment[]) => T): T => {
    if (existing.length + inputs.length > MAX_ATTACHMENTS) throw new ObjectiveStoreError("too_many_attachments");
    const top = existing.reduce((n, entry) => Math.max(n, entry.n), 0);
    const prepared = inputs.map((input, index) => {
      if (input.data.length > MAX_ATTACHMENT_BYTES) throw new ObjectiveStoreError("attachment_too_large");
      const info = imageInfo(input.data);
      if (!info || info.type !== input.type) throw new ObjectiveStoreError("attachment_unsupported");
      const attachment: ObjectiveAttachment = { id: randomUUID(), n: top + index + 1, name: attachmentName(input.name, info.type), bytes: input.data.length, at: now(), ...info };
      return { attachment, data: input.data, file: fileOf(commodoreId, objectiveId, attachment) };
    });
    const written: string[] = [];
    try {
      for (const { file, data } of prepared) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeFileExclusive(file, data);
        written.push(file);
      }
      return save([...existing, ...prepared.map(({ attachment }) => attachment)]);
    } catch (error) {
      // 레코드가 확정된 뒤 방송만 실패한 경우에는 레코드가 가리키는 이진을 거두지 않는다.
      const kept = new Set((load(commodoreId).get(objectiveId)?.attachments ?? []).map((entry) => fileOf(commodoreId, objectiveId, entry)));
      for (const file of written) if (!kept.has(file)) try { fs.rmSync(file, { force: true }); } catch { /* 자체 파일만 회수한다. */ }
      throw error;
    }
  };

  /** 구성원을 담은 저장 목표 — 실패·턴 좌표 같은 구성원 상태를 그 목표 파일에 둔다. 없으면(제거됨) null. */
  const memberOwner = (memberId: string): StoredObjective | null => {
    for (const commodoreId of commodoreIds()) for (const stored of load(commodoreId).values()) if ((stored.members ?? []).some((member) => member.id === memberId)) return stored;
    return null;
  };
  const locateStored = (objectiveId: string) => locate(objectiveId);
  const storedMemberOf = (memberId: string): StoredMember | undefined => memberOwner(memberId)?.members?.find((member) => member.id === memberId);
  /** 구성원 상태 쓰기 — 보드 변경 시각을 미루지 않는다(무보고 계산은 도메인 변경만 센다). 제거된 구성원이면 아무것도 쓰지 않는다. */
  const updateMember = (memberId: string, mutate: (member: StoredMember) => StoredMember) => {
    const owner = memberOwner(memberId);
    if (!owner) return;
    // 지휘관 Objective 이 이미 지워진 목표(정리 중)는 쓸 화면이 없다 — 구성원 상태를 거두는 호출이 정리를 막지 않게 건너뛴다.
    try { locateStored(owner.id); } catch (error) { if (error instanceof ObjectiveStoreError && error.code === "unknown_objective") return; throw error; }
    update(owner.id, (stored) => {
      const members = stored.members ?? [];
      const at = members.findIndex((member) => member.id === memberId);
      if (at < 0) return stored;
      const changed = mutate(members[at]!);
      if (changed === members[at] || JSON.stringify(changed) === JSON.stringify(members[at])) return stored;
      return { ...stored, members: members.map((member, ix) => (ix === at ? changed : member)) };
    }, false);
  };
  const update = (objectiveId: string, mutate: (stored: StoredObjective) => StoredObjective, touch = true, source?: "pr-observation"): Objective => {
    const { commodoreId, recorded, stored, node } = locate(objectiveId);
    // 인계 기록은 할 일이 끝난 동안에만 산다 — 기준 표시를 거두는 변경이 곧 인계를 거두고 목표를 진행 중으로 돌린다.
    const mutated = withLiveHolds(withoutDecisionRequest(withValidHandoff(mutate(stored))));
    if (mutated === stored) return project(stored, node);
    if (mutated.missions.length > MAX_MISSIONS) throw new ObjectiveStoreError("too_many_missions");
    if (hasCycle(graphOf(mutated.missions))) throw new ObjectiveStoreError("dependency_cycle");
    // 선행이 바뀌면 임무도 편성 순으로 다시 선다 — 목록·번호·지휘관 도구의 n 이 편성과 같은 순서를 말한다.
    const missions = lineupOrder(mutated.missions);
    const sorted = missions === mutated.missions ? mutated : { ...mutated, missions: [...missions] };
    // 옛 레코드에서 구상 표시는 「개시 전」의 유일한 흔적이다 — 그것을 지우는 편집(개시·중지·완료)이 새 판 표지를 먼저 굳힌다.
    // 그러지 않으면 중지나 실패한 개시 뒤에 옛 판정(started && !planning)이 개시한 목표로 읽는다.
    // 옛 판(enlisted:false)으로 저장된 레코드는 편집하는 김에 새 판(true)으로 고쳐 쓴다 — 읽기는 이미 목표로 한다.
    const ordered = typeof stored.enlisted !== "boolean" && typeof sorted.enlisted !== "boolean" && stored.planning === true && sorted.planning !== true ? { ...sorted, enlisted: true }
      : sorted.enlisted === false ? { ...sorted, enlisted: true } : sorted;
    // 따로 만든 Objective 의 첫 편집 — 여기서 레코드가 된다. 지금 서 있는 가상 자리를 그대로 굳혀 자리가 흔들리지 않게
    // 하고, 그래도 화면이 서버와 어긋나지 않도록 보드 줄을 함께 방송한다.
    const next = recorded ? ordered : { ...ordered, rank: virtualRank(node!), enlisted: true };
    return commit(commodoreId, next, !recorded, touch, source) ?? project(next, node);
  };

  const resultChecked = <T>(run: () => T): T => {
    try { return run(); }
    catch (error) { if (error instanceof ResultValidationError) throw new ObjectiveStoreError(error.code); throw error; }
  };
  const linkedEvidenceIds = (stored: StoredObjective) => new Set((stored.results ?? []).flatMap((entry) => entry.kind === "evidence" ? [entry.evidenceId] : []));
  const unknownEvidence = (stored: StoredObjective, evidenceId: string, resultIndex?: number) => {
    const linked = linkedEvidenceIds(stored);
    const cutoff = now() - RESULT_LIMITS.pendingEvidenceTtlMs;
    // 끝마디만 잘못 옮겼을 때도 후보가 상한 밖으로 밀리지 않게 한다. 첨부에는 여전히 전체 ID가 필요하다.
    const prefix = evidenceId.slice(0, evidenceId.lastIndexOf("-") + 1);
    const pendingEvidence = (stored.evidence ?? [])
      .filter((entry) => !linked.has(entry.evidenceId) && entry.capturedAt >= cutoff)
      .sort((a, b) => Number(b.evidenceId.startsWith(prefix)) - Number(a.evidenceId.startsWith(prefix)) || b.capturedAt - a.capturedAt)
      .slice(0, 5)
      .map(({ name, evidenceId }) => ({ name, evidenceId }));
    return new ObjectiveStoreError("unknown_evidence", undefined, {
      ...(resultIndex === undefined ? {} : { resultIndex }),
      hint: resultIndex === undefined
        ? "Check patch.evidenceId against result_seal. Nothing changed."
        : `Check results[${resultIndex}].evidenceId against result_seal. Nothing attached. Retry the full batch.`,
      ...(pendingEvidence.length ? { pendingEvidence } : {}),
    });
  };
  const makeResult = (stored: StoredObjective, input: ResultInput, { previous, resultIndex }: { previous?: ObjectiveResult; resultIndex?: number }): ObjectiveResult => {
    const at = now();
    const common = { id: previous?.id ?? randomUUID(), createdAt: previous?.createdAt ?? at, updatedAt: at,
      ...(input.label ? { label: input.label } : {}), ...(input.note ? { note: input.note } : {}), ...(input.sourceMissionId ? { sourceMissionId: input.sourceMissionId } : {}) };
    switch (input.kind) {
      case "pr": return { ...common, kind: "pr", ...prTarget(input.url), observation: previous?.kind === "pr" && previous.url === input.url ? previous.observation : { state: "unchecked", checkedAt: null, stale: true } };
      case "artifact": return { ...common, kind: "artifact", ...artifactTarget(input.url) };
      case "evidence": {
        // label만 고칠 때는 이미 보존된 bytes를 다시 수입하지 않는다. 새 id는 seal 서비스가 확인한다.
        const metadata = previous?.kind === "evidence" && previous.evidenceId === input.evidenceId
          ? { evidenceId: previous.evidenceId, name: previous.name, mediaType: previous.mediaType, bytes: previous.bytes, sha256: previous.sha256, capturedAt: previous.capturedAt, ...(previous.width ? { width: previous.width } : {}), ...(previous.height ? { height: previous.height } : {}) }
          : (() => {
            const { commodoreId } = locate(stored.id);
            const sealed = stored.evidence?.find((entry) => entry.evidenceId === input.evidenceId);
            if (!sealed) throw unknownEvidence(stored, input.evidenceId, resultIndex);
            const attached = stored.results?.some((entry) => entry.kind === "evidence" && entry.evidenceId === sealed.evidenceId);
            if (!attached && now() - sealed.capturedAt > RESULT_LIMITS.pendingEvidenceTtlMs) throw new ObjectiveStoreError("evidence_expired");
            const file = evidenceFile(commodoreId, stored.id, sealed);
            if (!fs.existsSync(file)) throw new ObjectiveStoreError("evidence_missing");
            const stat = fs.lstatSync(file);
            if (!stat.isFile() || stat.nlink !== 1 || stat.size !== sealed.bytes) throw new ObjectiveStoreError("invalid_evidence");
            const { ownerObjectiveId: _owner, ...metadata } = sealed;
            return metadata;
          })();
        const parsed = evidenceMetadataSchema.safeParse(metadata);
        if (!parsed.success || parsed.data.evidenceId !== input.evidenceId) throw new ObjectiveStoreError("invalid_evidence");
        return { ...common, kind: "evidence", ...parsed.data };
      }
    }
  };
  const checkCapacity = (files: number, bytes: number, limit: number) => {
    const filesOver = Math.max(0, files - limit);
    const bytesOver = Math.max(0, bytes - RESULT_LIMITS.totalEvidenceBytes);
    if (filesOver || bytesOver) throw new ObjectiveStoreError("evidence_capacity", undefined, { filesOver, bytesOver, hint: "Nothing in this call was saved." });
  };
  const checkedResults = (results: readonly ObjectiveResult[]): readonly ObjectiveResult[] => {
    if (results.length > RESULT_LIMITS.count) throw new ObjectiveStoreError("too_many_results", undefined, { resultsOver: results.length - RESULT_LIMITS.count, hint: "Nothing in this call was saved." });
    const evidence = results.filter((entry) => entry.kind === "evidence");
    checkCapacity(evidence.length, evidence.reduce((total, entry) => total + entry.bytes, 0), RESULT_LIMITS.evidenceCount);
    const parsed = storedResultsSchema.safeParse(results);
    if (!parsed.success) throw new ObjectiveStoreError("invalid_results");
    return parsed.data;
  };
  const assertResultTarget = (stored: StoredObjective, input: ResultInput | ObjectiveResult, replacing?: ObjectiveResult) => {
    if (stored.done) throw new ObjectiveStoreError("objective_done");
    // 기존 기록의 임무가 지워져도 결과물은 남는다. 새로 연결하는 임무만 현재 목표 안에서 확인한다.
    if (input.sourceMissionId && input.sourceMissionId !== replacing?.sourceMissionId && !stored.missions.some((mission) => mission.id === input.sourceMissionId)) throw new ObjectiveStoreError("unknown_mission");
    const duplicate = stored.results?.find((entry) => entry.id !== replacing?.id && resultIdentity(entry) === resultIdentity(input));
    if (duplicate) throw new ObjectiveStoreError("result_exists", undefined, { resultId: duplicate.id });
  };

  const liveEvidence = (stored: StoredObjective) => {
    const linked = linkedEvidenceIds(stored);
    const cutoff = now() - RESULT_LIMITS.pendingEvidenceTtlMs;
    return (stored.evidence ?? []).filter((entry) => linked.has(entry.evidenceId) || entry.capturedAt >= cutoff);
  };
  const sweepEvidence = (objectiveId: string) => {
    let { commodoreId, stored } = locate(objectiveId);
    const recordDir = objectiveDir(commodoreId, objectiveId);
    // 격리된 레코드가 참조하던 bytes는 고아로 단정하지 않는다. 복구 원본을 보존하고 그 목표의 새 seal만 닫는다.
    if (fs.existsSync(recordDir) && fs.readdirSync(recordDir).some((name) => name.startsWith(`${OBJECTIVE_FILE}.broken-`))) throw new ObjectiveStoreError("evidence_storage_quarantined");
    // 메타데이터도 증거 디렉터리도 없으면 두 번째 실경로 검사와 목록 조회가 필요 없다.
    // 링크를 따라가지 않고 부재만 확인한다. 고아 파일이 있을 수 있는 디렉터리는 그대로 검사한다.
    if (!stored.evidence?.length && !fs.lstatSync(recordDir, { throwIfNoEntry: false })?.isSymbolicLink()
      && !fs.lstatSync(path.join(recordDir, "evidence"), { throwIfNoEntry: false })) return;
    const retained = liveEvidence(stored);
    if (retained.length !== (stored.evidence ?? []).length) {
      update(objectiveId, (current) => ({ ...current, evidence: retained }), false);
      stored = locate(objectiveId).stored;
    }
    const dir = evidenceDir(commodoreId, objectiveId);
    if (!fs.existsSync(dir)) return;
    const wanted = new Set([...(stored.evidence ?? []).map((entry) => path.basename(evidenceFile(commodoreId, objectiveId, entry))),
      ...sealedVideos(stored).map((entry) => path.basename(videoFile(commodoreId, objectiveId, entry)))]);
    for (const entry of fs.readdirSync(dir)) {
      // 자체 UUID bytes와 중단된 exclusive-write tmp만 정리한다. 낯선 파일·디렉터리는 건드리지 않는다.
      if (wanted.has(entry) || !/^[a-f0-9-]{36}\.(?:png|jpg|webp|gif|txt|mp4|webm|mov)(?:\.\d+-[a-f0-9-]{36}\.tmp)?$/.test(entry)) continue;
      const file = path.join(dir, entry);
      if (fs.lstatSync(file).isDirectory()) throw new ObjectiveStoreError("unsafe_path");
      fs.unlinkSync(file);
    }
  };
  const cleanEvidence = (objectiveId: string) => { try { sweepEvidence(objectiveId); } catch { console.warn("[objectives] evidence_cleanup_failed"); } };

  // 모든 파일을 같은 보드 쓰기에 묶는다. 실패하면 저장된 manifest를 기준으로 고아 파일만 회수한다.
  const sealBatch = <T>(objectiveId: string, ownerObjectiveId: string, inputs: readonly EvidenceBytes[],
    commitBatch: (sealed: NonNullable<StoredObjective["evidence"]>) => T,
    /** 이 묶음이 대신할 증거를 뺀 보드. 다시 봉인할 때 옛 파일까지 세면 들어갈 자리가 있어도 거절된다. */
    replacing: (stored: StoredObjective) => StoredObjective = (stored) => stored): T => {
    if (!inputs.length) return commitBatch([]);
    sweepEvidence(objectiveId);
    const { commodoreId, stored } = locate(objectiveId);
    if (stored.done) throw new ObjectiveStoreError("objective_done");
    const manifest = replacing(stored).evidence ?? [];
    const linked = linkedEvidenceIds(stored);
    checkCapacity(manifest.filter((entry) => !linked.has(entry.evidenceId)).length + inputs.length,
      manifest.reduce((sum, entry) => sum + entry.bytes, 0) + inputs.reduce((sum, input) => sum + input.data.length, 0), RESULT_LIMITS.pendingEvidence);
    try {
      const sealed = inputs.map(({ data, ...details }) => {
        const parsed = storedEvidenceSchema.safeParse({ ...details, evidenceId: randomUUID(), capturedAt: now(), ownerObjectiveId });
        if (!parsed.success || parsed.data.bytes !== data.length || parsed.data.sha256 !== createHash("sha256").update(data).digest("hex")) throw new ObjectiveStoreError("invalid_evidence");
        const file = evidenceFile(commodoreId, objectiveId, parsed.data);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeFileExclusive(evidenceFile(commodoreId, objectiveId, parsed.data), data);
        return parsed.data;
      });
      return commitBatch(sealed);
    } catch (error) {
      cleanEvidence(objectiveId);
      throw error;
    }
  };

  const handedOff = (stored: StoredObjective, input: Parameters<ObjectiveStore["handOff"]>[1]): StoredObjective => {
    if (!awaitingHandoff(stored)) throw new ObjectiveStoreError("not_awaiting_handoff");
    const at = now();
    const handoff: StoredHandoff = { by: input.by, at };
    return { ...action(stored, input.by, "hand-off", { handoff }), extensionActive: undefined, handoff };
  };

  const marked = (stored: StoredObjective, criterionId: string, evidence: string | null): StoredObjective => {
    if (stored.criteriaProposals?.length) throw new ObjectiveStoreError("criteria_pending");
    const criteria = stored.criteria ?? [];
    const target = criteria.find((entry) => entry.id === criterionId);
    if (!target) throw new ObjectiveStoreError("unknown_criterion");
    const met = evidence?.trim() || undefined;
    // 회차가 끝날 때까지 옛 기준의 충족은 사람이 승인한 recheck로만 풀린다 — 구상 뒤 수행 중에도 같다.
    if (!met && target.met && stored.extensionActive && stored.extensions?.at(-1)?.criterionIds.includes(criterionId)) throw new ObjectiveStoreError("recheck_approval_required");
    if (target.met === met) return stored;
    return { ...stored, criteria: criteria.map((entry) => (entry.id === criterionId ? { id: entry.id, text: entry.text, by: entry.by, ...(met ? { met } : {}) } : entry)) };
  };

  const isVideo = (file: EvidenceBytes | VideoBytes): file is VideoBytes => file.mediaType in VIDEO_EXTENSIONS;
  // ── 항해 ──────────────────────────────────────────────────────────────────
  /** 쓸 수 있는 항해인가. 승격은 같은 관문을 Swarm으로 지난다. */
  const openVoyage = (stored: StoredObjective, mode: "swarm" | "voyage" = "voyage"): StoredObjective => {
    if (stored.removed) throw new ObjectiveStoreError("objective_removed");
    if (stored.executionMode !== mode) throw new ObjectiveStoreError(mode === "swarm" ? "not_swarm" : "not_voyage");
    if (stored.done) throw new ObjectiveStoreError("objective_done");
    return stored;
  };
  /** 옛 목표의 임무·기준 쓰기 — 항해는 임무가 없고 기준은 봉인·돌려보내기·변경으로만 바뀐다. */
  const legacyBoard = (stored: StoredObjective): StoredObjective => {
    if (stored.executionMode === "voyage") throw new ObjectiveStoreError("voyage_no_missions", undefined, { hint: "A Voyage runs on criteria set by the Commodore." });
    return stored;
  };
  const voyageCriterion = (stored: StoredObjective, criterionId: string): StoredCriterion => {
    const target = stored.criteria?.find((entry) => entry.id === criterionId);
    if (!target) throw new ObjectiveStoreError("unknown_criterion");
    return target;
  };
  const voyageCriteria = (input: readonly VoyageCriterionInput[], by: ObjectiveActor): readonly StoredCriterion[] => input.map(({ text, evidence }) => ({ id: randomUUID(), text, by, evidence }));
  const checkedReason = (reason: string): string => {
    const text = reason.trim();
    if (!text || text.length > MAX_CRITERION_REASON) throw new ObjectiveStoreError("invalid_reason", undefined, { limit: MAX_CRITERION_REASON });
    return text;
  };
  /** 기준 하나의 변경을 기록하고 지휘관에게 알릴 편집으로 쌓는다. `text`는 바뀌기 전(더한 기준은 새) 문구다. 옛 버전도 읽는 행위 종류만 쓴다. */
  const criterionEdited = (stored: StoredObjective, by: ObjectiveReviewer, kind: ObjectiveCriterionProposal["kind"], target: Pick<StoredCriterion, "id" | "text">, reason: string): StoredObjective => ({
    ...action(stored, by, "edit", { kinds: ["criteria"], targetId: target.id, proposal: { id: randomUUID(), kind, target: target.id, text: target.text, reason } }),
    edited: { at: now(), kinds: [...new Set([...(stored.edited?.kinds ?? []), "criteria" as const])],
      actors: [...(stored.edited?.actors ?? []).filter((actor) => JSON.stringify(actor) !== JSON.stringify(by)), by] },
  });
  /** 이번 회차에 세운 기준만 회차 상한으로 센다. 앞 회차의 봉인된 기준은 전체 상한에만 든다. */
  const withAddedCriteria = (stored: StoredObjective, input: readonly VoyageCriterionInput[], by: ObjectiveReviewer, reason: string): StoredObjective => {
    const before = new Set(stored.extensions?.at(-1)?.criterionIds ?? []);
    const current = stored.criteria ?? [];
    if (current.filter((entry) => !before.has(entry.id)).length + input.length > MAX_VOYAGE_CRITERIA) throw new ObjectiveStoreError("too_many_criteria", undefined, { limit: MAX_VOYAGE_CRITERIA });
    if (current.length + input.length > MAX_CRITERIA) throw new ObjectiveStoreError("too_many_criteria", undefined, { limit: MAX_CRITERIA, hint: "Start a new objective." });
    const added = voyageCriteria(input, by);
    return added.reduce<StoredObjective>((next, entry) => criterionEdited(next, by, "add", entry, reason), { ...stored, criteria: [...current, ...added] });
  };
  /** 이 기준들의 봉인과, 다른 기준이 함께 가리키지 않는 증거를 거둔다. */
  const withoutSealed = (stored: StoredObjective, criterionIds: readonly string[]): StoredObjective => {
    const kept = new Set((stored.criteria ?? []).flatMap((entry) => criterionIds.includes(entry.id) ? [] : entry.seal?.resultIds ?? []));
    const drop = new Set((stored.criteria ?? []).flatMap((entry) => criterionIds.includes(entry.id) ? entry.seal?.resultIds ?? [] : []).filter((id) => !kept.has(id)));
    const files = new Set((stored.results ?? []).flatMap((entry) => drop.has(entry.id) && entry.kind === "evidence" ? [entry.evidenceId] : []));
    return { ...stored, results: stored.results?.filter((entry) => !drop.has(entry.id)), evidence: stored.evidence?.filter((entry) => !files.has(entry.evidenceId)),
      criteria: stored.criteria?.map((entry) => criterionIds.includes(entry.id) ? (({ seal: _seal, met: _met, ...rest }) => rest)(entry) : entry) };
  };
  /** 새 일이 시작되면 Swarm의 보고는 옛것이다. 항해에 남은 보고는 승격 전 기록이라 거두지 않는다. */
  const withoutSwarmReport = (stored: StoredObjective): StoredObjective => stored.executionMode === "swarm" && stored.swarmReport ? (({ swarmReport: _report, ...rest }) => rest)(stored) : stored;
  /** 지휘관에게 전하는 말 — 새 세션과 보드 읽기에도 남는다. */
  const steerNoticed = (stored: StoredObjective, by: ObjectiveActor, context: string | undefined): StoredObjective => {
    const trimmed = context?.trim();
    if (!trimmed) return stored;
    const clipped = trimmed.length <= MAX_STEER_NOTICE_TEXT ? trimmed : (() => {
      let end = MAX_STEER_NOTICE_TEXT - 1;
      if (end > 0 && trimmed.charCodeAt(end - 1) >= 0xd800 && trimmed.charCodeAt(end - 1) <= 0xdbff) end -= 1;
      return `${trimmed.slice(0, end)}…`;
    })();
    const notice: ObjectiveSteerNotice = { id: randomUUID(), at: now(), by, text: clipped };
    return { ...stored, steerNotices: [...(stored.steerNotices ?? []), notice].slice(-MAX_STEER_NOTICES) };
  };

  const missionOf = (stored: StoredObjective, missionId: string): { at: number; mission: StoredMission } => {
    const at = stored.missions.findIndex((mission) => mission.id === missionId);
    if (at < 0) throw new ObjectiveStoreError("unknown_mission");
    return { at, mission: stored.missions[at]! };
  };
  const replaceMission = (stored: StoredObjective, at: number, mission: StoredMission): StoredObjective => {
    const missions = [...stored.missions];
    missions[at] = mission;
    return { ...stored, missions };
  };
  /** 자리가 정해졌다 — 미분류 표시를 뗀다. */
  const placed = (mission: StoredMission): StoredMission => (mission.unplaced ? (({ unplaced: _unplaced, ...rest }) => ({ ...rest, by: mission.by ?? "human" }))(mission) : mission);
  const withoutAssignment = (mission: StoredMission): StoredMission => {
    if (mission.assignmentTs === undefined && mission.quietWokenFor === undefined) return mission;
    const { assignmentTs: _assignmentTs, quietWokenFor: _quietWokenFor, ...rest } = mission;
    return rest;
  };
  const assignmentNoted = (objectiveId: string) => { options.onAssignment?.(objectiveId); };
  const withoutEdge = (mission: StoredMission, id: string): StoredMission => ({ ...mission, prerequisites: mission.prerequisites.filter((edge) => edge.id !== id) });
  const proposalsOf = (stored: StoredObjective, input: readonly CriterionProposalInput[]): readonly ObjectiveCriterionProposal[] => {
    const criteria = stored.criteria ?? [];
    const added = input.filter((proposal) => "text" in proposal && !("revise" in proposal)).length;
    if (criteria.length + added > MAX_CRITERIA) throw new ObjectiveStoreError("too_many_criteria");
    const targets = new Set<string>();
    return input.map((proposal): ObjectiveCriterionProposal => {
      const id = randomUUID();
      if (!("revise" in proposal) && !("retire" in proposal) && !("recheck" in proposal)) return { id, kind: "add", text: proposal.text };
      const reference = "revise" in proposal ? proposal.revise : "retire" in proposal ? proposal.retire : proposal.recheck;
      if ("recheck" in proposal && !stored.extensionActive) throw new ObjectiveStoreError("recheck_not_extension");
      const target = typeof reference === "number" ? criteria[reference - 1] : criteria.find((criterion) => criterion.id === reference);
      if (!target) throw new ObjectiveStoreError("unknown_criterion");
      if ("recheck" in proposal && (!target.met || !stored.extensions!.at(-1)!.criterionIds.includes(target.id))) throw new ObjectiveStoreError("criterion_not_recheckable");
      if (targets.has(target.id)) throw new ObjectiveStoreError("duplicate_criterion_proposal");
      targets.add(target.id);
      return "revise" in proposal
        ? { id, kind: "revise", target: target.id, text: proposal.text }
        : { id, kind: "retire" in proposal ? "retire" : "recheck", target: target.id, reason: proposal.reason };
    });
  };
  const approve = (stored: StoredObjective, proposal: ObjectiveCriterionProposal): StoredObjective => {
    const criteria = stored.criteria ?? [];
    if (proposal.kind === "add") {
      if (criteria.length >= MAX_CRITERIA) throw new ObjectiveStoreError("too_many_criteria");
      return { ...stored, criteria: [...criteria, { id: randomUUID(), text: proposal.text!, by: "commander" }] };
    }
    if (!criteria.some((criterion) => criterion.id === proposal.target)) throw new ObjectiveStoreError("unknown_criterion");
    return { ...stored, criteria: proposal.kind === "retire"
      ? criteria.filter((criterion) => criterion.id !== proposal.target)
      : criteria.map((criterion) => criterion.id === proposal.target ? (({ met: _met, ...rest }) => ({ ...rest, ...(proposal.kind === "revise" ? { text: proposal.text! } : {}) }))(criterion) : criterion) };
  };

  const extended = (stored: StoredObjective, context: string, by: ObjectiveActor = "human", direct = false): StoredObjective => {
    if (stored.removed) throw new ObjectiveStoreError("objective_removed");
    if (!stored.done && !awaitingReview(stored)) throw new ObjectiveStoreError("not_in_review");
    const request = context.trim();
    if (!request || request.length > MAX_CONTEXT) throw new ObjectiveStoreError("invalid_request");
    if (direct) {
      if (typeof by !== "object" || by.kind !== "commodore") throw new ObjectiveStoreError("permission_required");
      if (stored.criteriaProposals?.length) throw new ObjectiveStoreError("criteria_pending");
      if (!settled(stored) || request.length > MAX_MISSION_TEXT) throw new ObjectiveStoreError("plan_required");
      if (stored.missions.length >= MAX_MISSIONS) throw new ObjectiveStoreError("too_many_missions");
    }
    const extensions = stored.extensions ?? [];
    return { ...action(withoutDecisionRequest(stored), by, "extend"),
      ...(direct ? { missions: [...stored.missions, { id: randomUUID(), text: request, prerequisites: [], by }] } : {}), done: undefined, handoff: undefined, lifecycleIntent: undefined,
      planning: true, criteriaOpen: true, planRequest: request, planRequestBy: by, extensionActive: true,
      extensions: [...extensions, { n: extensions.length + 1, at: now(), by, context: request,
        missionIds: stored.missions.map((mission) => mission.id), criterionIds: (stored.criteria ?? []).map((criterion) => criterion.id), previousHandoff: stored.handoff ?? null }],
    };
  };

  // 보드 저장·방송과 분리한다. 삭제된 목표의 디렉터리를 다시 만들거나 링크를 따라가지 않는다.
  const wakeReadFile = (objective: Objective) => {
    const dir = objectiveDir(objective.commodoreId, objective.id);
    if (fs.lstatSync(dir).isSymbolicLink()) throw new ObjectiveStoreError("unsafe_path");
    const file = containedFile(dir, "commodore-reads.json");
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new ObjectiveStoreError("unsafe_path");
    return file;
  };
  const commanderContext = createCommanderContext();
  const generation = (id: string) => options.observe?.(id)?.generation ?? "";

  const store: ObjectiveStore = {
    readCommanderContext(objective, sessionLabel) {
      const { id } = objective;
      return commanderContext.read(id, generation(id), sessionLabel ?? "", store.standingDecisions(id));
    },
    wakeReads(objective) {
      try {
        const data = JSON.parse(fs.readFileSync(wakeReadFile(objective), "utf8"));
        return wakeReadSchema.safeParse(data).data ?? {};
      } catch { return {}; }
    },
    saveWakeReads(objective, reads) {
      try { writeFileExclusive(wakeReadFile(objective), Buffer.from(JSON.stringify(reads))); }
      catch { /* 확인 기록을 저장하지 못해도 턴과 도구는 성공한다. 다음 깨움에서 다시 보여 준다. */ }
    },
    forgetOwner(commodoreId) {
      cache.get(commodoreId)?.forEach((_, id) => commanderContext.forget(id));
      cache.delete(commodoreId);
    },
    list: (commodoreId) => visible(commodoreId).map(({ stored, node }) => project(stored, node)),
    records: (commodoreId) => visible(commodoreId, true).flatMap(({ stored, node }) => stored.removed ? [] : [project(stored, node)]),
    // 보관된 목표도 관계·복구·purge 소유권은 가진다. 활성 공급은 list만 사용한다.
    all: () => commodoreIds().flatMap((commodoreId) => visible(commodoreId, true).map(({ stored, node }) => project(stored, node))),
    prTargets: () => commodoreIds().flatMap((commodoreId) => {
      // 레코드 없는 목표에는 결과물이 없다. PR이 있는 보드만 기존 가시성·정렬 규칙을 적용한다.
      for (const entry of load(commodoreId).values()) {
        if (!entry.results?.some((result) => result.kind === "pr")) continue;
        return visible(commodoreId, true).flatMap(({ stored }) => (stored.results ?? []).flatMap((result) =>
          result.kind === "pr" ? [{ objectiveId: stored.id, done: !!stored.done, result }] : []));
      }
      return [];
    }),
    find: (objectiveId) => { try { const { stored, node } = locate(objectiveId); return project(stored, node); } catch { return null; } },
    sharedDir(commodoreId, objectiveId) {
      const dir = containedFile(objectiveDir(commodoreId, objectiveId), "shared");
      // 증거의 신뢰 디렉터리는 목표가 소유한다 — 기동 환경과 무관하게, 처음 물을 때 만든다.
      try { if (fs.lstatSync(dir).isSymbolicLink()) throw new ObjectiveStoreError("unsafe_path"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      }
      return realOf(dir);
    },
    sharedPath(commodoreId, objectiveId) {
      const shared = path.join(objectiveDir(commodoreId, objectiveId), "shared");
      let stat: fs.Stats;
      try { stat = fs.lstatSync(shared); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return null; }
      // 링크·일반 디렉터리가 아니면 읽지 않는다 — 목록은 빈 목록, 파일은 404 로 답한다.
      if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
      return realOf(shared);
    },
    findMember(objectiveId) {
      for (const objective of store.all()) {
        const member = objective.members.find((candidate) => candidate.id === objectiveId);
        if (member) return { objective, memberId: member.id, missionId: objective.missions.find((mission) => mission.member === member.id)?.id ?? null };
      }
      return null;
    },

    adopt(objectiveId, init, pending) {
      const node = sessionRecord(objectiveId);
      if (!pending && (!node)) throw new ObjectiveStoreError("unknown_objectiveRecord");
      const commodoreId = pending?.commodoreId ?? node!.commodoreId;
      const existing = load(commodoreId).get(objectiveId);
      if (existing && (!options.storage || existing.pending || existing.boardUpdatedAt !== undefined)) throw new ObjectiveStoreError("already_objective");
      const executionMode = newObjectiveMode(init);
      const criteria = executionMode === "voyage" ? voyageCriteria(checkedVoyageCriteria(init.criteria), init.by ?? "human") : [];
      const stored: StoredObjective = {
        id: objectiveId,
        // 새 목표는 저장된 자리의 맨 아래(양수 밴드)에 선다 — 레코드 없는 목표들 밑이다.
        rank: bottomRank(commodoreId),
        ...(pending ? draftFields(pending) : {}),
        note: init.note ?? "",
        ...(init.dueDate ? { dueDate: init.dueDate } : {}),
        ...(init.today ? { today: true as const } : {}),
        ...(init.addedBy ? { addedBy: init.addedBy } : {}),
        requestSource: objectiveRequestSourceSchema.parse(init.requestSource ?? { kind: "direct" }),
        executionMode,
        ...(init.origin ? { origin: init.origin } : {}),
        ...(criteria.length ? { criteria } : {}),
        enlisted: true,
        missions: [],
      };
      return withAttachmentFiles(commodoreId, objectiveId, [], init.attachments ?? [], (attachments) => {
        const complete = attachments.length ? { ...stored, attachments: [...attachments] } : stored;
        return commit(commodoreId, complete, true) ?? project(complete, node);
      });
    },

    pending(objectiveId) { try { return pendingPreset(locate(objectiveId).stored); } catch { return null; } },
    patchPending: (objectiveId, patch) => update(objectiveId, (stored) => {
      if (!stored.pending) throw new ObjectiveStoreError("unknown_objective");
      const next = { ...pendingPreset(stored)!, ...patch };
      return { ...stored, ...draftFields(next) };
    }),
    launched: (objectiveId) => update(objectiveId, (stored) => {
      if (!stored.pending) return stored;
      // 라우팅 의도는 여기서 지우지 않는다. 휴면 메타데이터만 만드는 보관도 이 함수를 부르고, 판단은 실제 첫 기동이 한다.
      const { pending: _pending, ...rest } = stored;
      return rest;
    }),
    removePending(objectiveId) {
      const { commodoreId, stored, node } = locate(objectiveId);
      if (node || !stored.pending) throw new ObjectiveStoreError("unknown_objective");
      if (options.storage) options.storage.forget(commodoreId, objectiveId);
      else fs.rmSync(objectiveDir(commodoreId, objectiveId), { recursive: true, force: true });
      load(commodoreId).delete(objectiveId);
      options.emit({ op: "remove", commodoreId, objectiveId });
      // 받은 목표의 되돌리기 가능 여부는 원본이 남아 있는지에서 나온다 — 비우기·보관 기한 어느 쪽으로 지워도 열린 보드가 곧바로 알게 다시 방송한다.
      for (const target of load(commodoreId).values()) if (target.merged?.some((entry) => entry.sourceId === objectiveId)) announce(commodoreId, target);
    },
    migratedRemoval: (objectiveId) => update(objectiveId, (stored) => {
      if (options.objectiveRecords.describe?.(objectiveId)?.location !== "archived") throw new ObjectiveStoreError("objectiveRecord_not_archived");
      if (!stored.removed) return stored;
      const { pending: _pending, removed, ...rest } = stored;
      return { ...rest, archivedRemoval: removed };
    }),
    tidyMerge(targetId, sourceIds, by) {
      const requested = [...new Set(sourceIds)];
      if (requested.includes(targetId)) throw new ObjectiveStoreError("merge_into_self");
      const previous = locate(targetId).stored;
      // 받은 파일 확정 후 원본 삭제/응답이 끊겨도 같은 요청은 내용을 다시 붙이지 않는다.
      const recorded = new Set((previous.merged ?? []).filter((entry) => entry.source).map((entry) => entry.sourceId));
      const sources = requested.filter((id) => !recorded.has(id) || store.find(id) !== null);
      const refusals: { objectiveId: string; reason: string; kinds?: readonly string[] }[] = [targetId, ...sources].flatMap((id) => { const reason = tidyRefusal(id); return reason ? [{ objectiveId: id, reason }] : []; });
      // 원본에만 있고 브리핑·기준으로 옮길 수 없는 것 — 합치면 사람의 보드에서 조용히 사라진다.
      // 합치기는 한 보드 안에서만 — 다른 Theater 의 목표를 옮기면 원본 보드가 받은 목표를 가리킬 수 없다.
      const targetOwner = refusals.some((entry) => entry.objectiveId === targetId) ? null : locate(targetId).commodoreId;
      for (const id of sources) {
        if (refusals.some((entry) => entry.objectiveId === id)) continue;
        if (targetOwner && locate(id).commodoreId !== targetOwner) { refusals.push({ objectiveId: id, reason: "other_theater" }); continue; }
        const stored = locate(id).stored;
        const kept = ([["missions", stored.missions.length], ["members", stored.members?.length ?? 0], ["attachments", stored.attachments?.length ?? 0], ["results", stored.results?.length ?? 0], ["followups", stored.followups?.length ?? 0], ["merged", stored.merged?.length ?? 0],
          // 기준은 항해끼리만 옮길 수 있다. Swarm에는 놓을 자리가 없다.
          ["criteria", stored.executionMode === "voyage" && locate(targetId).stored.executionMode !== "voyage" ? stored.criteria?.length ?? 0 : 0]] as const).filter(([, count]) => count > 0).map(([kind]) => kind);
        if (kept.length) refusals.push({ objectiveId: id, reason: "merge_would_drop", kinds: kept });
      }
      if (refusals.length) throw new ObjectiveStoreError("tidy_refused", undefined, { refusals });
      const at = now();
      const target = locate(targetId).stored;
      let note = target.note;
      const criteria = [...(target.criteria ?? [])];
      const merged: StoredMerge[] = [];
      for (const id of sources) {
        if (recorded.has(id)) continue;
        const { stored, node } = locate(id);
        const title = project(stored, node).title;
        // 출처가 보이게 제목을 머리에 두고 원본 브리핑을 그대로 잇는다 — 되돌릴 때 이 구간 그대로를 찾는다.
        const noteBlock = `${note ? "\n\n" : ""}---\n\n**${title}**${stored.note ? `\n\n${stored.note}` : ""}`;
        note += noteBlock;
        const criteriaIds: string[] = [];
        for (const criterion of stored.criteria ?? []) {
          if (criteria.some((existing) => existing.text === criterion.text)) continue;
          const moved: StoredCriterion = { id: randomUUID(), text: criterion.text, by: criterion.by, ...(criterion.evidence ? { evidence: criterion.evidence } : {}) };
          criteria.push(moved);
          criteriaIds.push(moved.id);
        }
        // 소유·Theater는 읽기 때 붙인 좌표다 — 중첩 스냅샷에도 파일 계약을 지켜 cwd와 원본 내용만 남긴다.
        const { commodoreId: _owner, theaterId: _location, theaterIdExplicit: _explicit, ...source } = stored;
        merged.push({ sourceId: id, title, at, by: by.objectiveId, ...(by.title ? { byTitle: by.title } : {}), noteBlock, criteriaIds, source });
      }
      if (note.length > MAX_NOTE) throw new ObjectiveStoreError("note_too_long", undefined, { limit: MAX_NOTE });
      const limit = target.executionMode === "voyage" ? MAX_VOYAGE_CRITERIA : MAX_CRITERIA;
      if (criteria.length > limit) throw new ObjectiveStoreError("too_many_criteria", undefined, { limit });
      const result = update(targetId, (stored) => ({ ...stored, note, criteria, merged: [...(stored.merged ?? []), ...merged] }));
      // 받은 목표 파일을 먼저 확정한다. 원본 삭제가 실패해도 내용은 양쪽에 남는다.
      for (const id of sources) store.removePending(id);
      return result;
    },
    patch: (objectiveId, input, edit) => update(objectiveId, (stored) => {
      const next = {
        ...stored,
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.planRequest !== undefined ? { planRequest: input.planRequest, planRequestBy: input.planRequestBy ?? "human" } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate ?? undefined } : {}),
        ...(input.today !== undefined ? { today: input.today ? true as const : undefined } : {}),
      };
      return edit ? editedStored(next, edit.kinds, edit.by) : next;
    }),

    memberFailure: (memberId) => storedFailure(storedMemberOf(memberId)?.failure),
    settleMemberFailure(memberId, failure) {
      let state: ObjectiveMemberFailure | undefined;
      updateMember(memberId, (member) => {
        const { failure: previous, ...rest } = member;
        if (!failure) return previous === undefined ? member : rest;
        state = { ...failure, consecutiveFailures: (storedFailure(previous)?.consecutiveFailures ?? 0) + 1 };
        return { ...rest, failure: state };
      });
      return state;
    },
    settleMemberUnreported(memberId, unreported) {
      updateMember(memberId, (member) => {
        const { unreported: previous, ...rest } = member;
        if (!unreported) return previous === undefined ? member : rest;
        return { ...rest, unreported };
      });
    },
    acknowledgeMemberFailure(memberId) {
      updateMember(memberId, (member) => ({
        ...member,
        ...(member.failure ? { failure: { ...member.failure, acknowledged: true as const } } : {}),
        ...(member.unreported ? { unreported: { ...member.unreported, acknowledged: true as const } } : {}),
      }));
    },
    recordMemberNotificationFailure(memberId, notificationFailure, signal = "failure") {
      updateMember(memberId, (member) => signal === "unreported"
        ? (member.unreported ? { ...member, unreported: { ...member.unreported, notificationFailure } } : member)
        : (member.failure ? { ...member, failure: { ...member.failure, notificationFailure } } : member));
    },
    memberTurn: (memberId) => storedTurn(storedMemberOf(memberId)?.settledTurn),
    setMemberTurn(memberId, turn) {
      updateMember(memberId, (member) => ({ ...member, settledTurn: { ...(turn.generation !== undefined ? { generation: turn.generation } : {}), revision: turn.revision } }));
    },
    memberDelivered: (memberId) => { const at = storedMemberOf(memberId)?.deliveredAt; return typeof at === "number" && Number.isFinite(at) ? at : undefined; },
    setMemberDelivered(memberId, at) {
      updateMember(memberId, (member) => member.deliveredAt !== undefined && at <= member.deliveredAt ? member : { ...member, deliveredAt: at });
    },
    recordDispatch(memberId, at) {
      updateMember(memberId, (member) => member.dispatchedAt !== undefined && at <= member.dispatchedAt ? member : { ...member, dispatchedAt: at });
    },
    appendMessage(objectiveId, message) {
      update(objectiveId, (stored) => ({ ...stored, messages: [...(stored.messages ?? []), message] }));
      return message;
    },
    setMessageDelivery(objectiveId, messageId, delivery) {
      update(objectiveId, (stored) => ({
        ...stored,
        messages: (stored.messages ?? []).map((entry) => entry.messageId === messageId ? { ...entry, delivery } : entry),
      }));
    },
    heldMessages(objectiveId) {
      return this.messages(objectiveId).filter((entry) => entry.delivery === "held");
    },
    messages(objectiveId) {
      try { return locate(objectiveId).stored.messages ?? []; }
      catch { return []; }
    },
    channelTold(objectiveId, sessionId) {
      try { return (locate(objectiveId).stored.channelTold ?? []).includes(sessionId); }
      catch { return false; }
    },
    markChannelTold(objectiveId, sessionId) {
      update(objectiveId, (stored) => {
        const told = stored.channelTold ?? [];
        return told.includes(sessionId) ? stored : { ...stored, channelTold: [...told, sessionId].slice(-80) };
      });
    },
    memberDispatch(memberId) {
      const member = storedMemberOf(memberId);
      return member ? missionDispatch(undefined, member) : null;
    },
    unreportedNoticeFor: (memberId) => { const at = storedMemberOf(memberId)?.unreportedNoticeFor; return typeof at === "number" && Number.isFinite(at) ? at : undefined; },
    setUnreportedNoticeFor(memberId, at) {
      updateMember(memberId, (member) => ({ ...member, unreportedNoticeFor: at }));
    },
    recordReceipt(memberId, at) {
      updateMember(memberId, (member) => ({ ...member, receivedAt: at }));
    },
    refresh(objectiveId) {
      const node = sessionRecord(objectiveId);
      if (!node) {
        for (const commodoreId of commodoreIds()) {
          const stored = load(commodoreId).get(objectiveId);
          if (stored?.pending) announce(commodoreId, stored);
        }
        return;
      }
      if (objectiveNode(node.commodoreId, objectiveId)) {
        const stored = load(node.commodoreId).get(objectiveId) ?? bareRecord(objectiveId);
        options.emit({ op: "upsert", commodoreId: node.commodoreId, objectiveId: objectiveId, objective: project(stored, node) });
        return;
      }
      // 담당 Objective 이 바뀌었다(세션 이름 등) — 그 임무가 있는 목표를 다시 방송한다.
      for (const owner of load(node.commodoreId).values()) {
        if (!(owner.members ?? []).some((member) => member.id === objectiveId)) continue;
        const objective = view(node.commodoreId, owner);
        if (objective) options.emit({ op: "upsert", commodoreId: node.commodoreId, objectiveId: objective.id, objective });
      }
    },

    forget(objectiveId) {
      for (const commodoreId of commodoreIds()) {
        const objectives = load(commodoreId);
        if (objectives.has(objectiveId)) {
          // 복원 불가로 확정됐다 — 그 목표의 디렉터리가 통째로 사라진다(붙인 이미지도 함께). 지운 뒤에야 캐시를 갈고
          // 방송한다. 없는 디렉터리는 `force` 가 넘기고, 그 밖의 삭제 실패는 전파한다 — 지우지 못한 목표를 지운 척하면
          // 다음 기동이 남은 파일을 되살린다.
          if (options.storage) options.storage.forget(commodoreId, objectiveId);
          else fs.rmSync(objectiveDir(commodoreId, objectiveId), { recursive: true, force: true });
          objectives.delete(objectiveId);
          commanderContext.forget(objectiveId);
          options.emit({ op: "remove", commodoreId, objectiveId: objectiveId });
        }
        // 세션이 사라져도 구성원 id와 역할은 남는다. 다음 개시가 같은 id로 다시 만들 수 있다.
        for (const owner of objectives.values()) {
          if (!(owner.members ?? []).some((member) => member.id === objectiveId)) continue;
          const projected = view(commodoreId, owner);
          if (projected) options.emit({ op: "upsert", commodoreId, objectiveId: projected.id, objective: projected });
        }
      }
    },


    // 완료는 상태이지 연결 해제가 아니다 — 담당 연결은 그대로 남아 묶음·이동이 살아 있다.
    complete: (objectiveId, by = "human") => update(objectiveId, (stored) => {
      if (stored.done) return stored;
      // 항해는 봉인된 증거로 판정한다. 사람은 언제든 끝낼 수 있다.
      if (stored.executionMode === "voyage" && by !== "human" && !awaitingReview(stored)) throw new ObjectiveStoreError("criteria_unsealed", undefined, {
        unsealed: (stored.criteria ?? []).flatMap((entry, index) => criterionSealed(entry) ? [] : [index + 1]), hint: "Wait for the seals, or change criteria that no longer apply." });
      // 인계 대기는 넘기기를 거쳐야 완료된다. 남은 후보가 있으면 고르지 않은 완료도 후보 검토의 경계를 지난다 —
      // 그 밖의(진행 중이며 후보가 없는) 목표의 완료는 지금 그대로다. Swarm 은 모드와 보고를 그대로 두고 완료만 기록한다.
      if (awaitingHandoff(stored) || (stored.followups ?? []).some((candidate) => candidate.state === "open")) assertReviewable(stored);
      return { ...action(withoutDecisionRequest(stored), by, "complete"), done: { at: now(), by }, planning: undefined, criteriaOpen: undefined, extensionActive: undefined, lifecycleIntent: undefined };
    }),
    reopen: (objectiveId, lifecycleIntent, by = "human") => update(objectiveId, (stored) => (stored.done ? { ...action(stored, by, "reopen"), done: undefined, lifecycleIntent } : stored)),
    extend: (objectiveId, context, lifecycleIntent, by = "human", direct) => update(objectiveId, (stored) => {
      legacyBoard(stored);
      const next = extended(stored, context, by, direct);
      // 완료 표시는 복원이 성공하기 전까지 남긴다. 재시작도 같은 의도를 적용한다.
      return lifecycleIntent ? { ...stored, lifecycleIntent: { ...lifecycleIntent, extensionContext: context.trim(), by, ...(direct ? { direct: true } : {}) } } : next;
    }),
    lifecycleIntent: (objectiveId) => { try { return locate(objectiveId).stored.lifecycleIntent; } catch (error) { if (error instanceof ObjectiveStoreError && error.code === "unknown_objective") return undefined; throw error; } },
    acknowledgeObjectiveIntent(objectiveId, requestId) {
      update(objectiveId, (stored) => stored.lifecycleIntent?.requestId === requestId
        ? stored.lifecycleIntent.extensionContext !== undefined ? extended(stored, stored.lifecycleIntent.extensionContext, stored.lifecycleIntent.by, stored.lifecycleIntent.direct) : { ...stored, lifecycleIntent: undefined }
        : stored);
    },
    handOff: (objectiveId, input) => update(objectiveId, (stored) => handedOff(stored, input)),
    swarmReport: (objectiveId, input) => update(objectiveId, (stored) => {
      if (stored.removed) throw new ObjectiveStoreError("objective_removed");
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      if (stored.executionMode !== "swarm") throw new ObjectiveStoreError("not_swarm");
      const report: SwarmReport = {
        at: now(),
        by: input.by,
        summary: [...input.summary],
        files: [...input.files],
        ...(input.recommendation ? { recommendation: input.recommendation } : {}),
      };
      return { ...stored, swarmReport: report };
    }),
    promote: (objectiveId, by, criteria, context) => {
      const checked = checkedVoyageCriteria(criteria);
      return update(objectiveId, (stored) => {
        openVoyage(stored, "swarm");
        // 앞선 보고는 거두지 않는다. 임무로 옮길 자리가 없으므로 Swarm에서 한 일의 기록으로 남고, 파일은 공유 폴더에 그대로 있다.
        const next = steerNoticed({ ...stored, stoppedAt: undefined }, by, context);
        // 시작 전에 승격하면 이어지는 개시가 시작을 남긴다.
        const started = stored.commenced ? { ...action(next, by, "commence"), commencedBy: by } : next;
        return { ...started, executionMode: "voyage" as const, promotedAt: now(), criteria: voyageCriteria(checked, by) };
      });
    },
    criterionSeal: (objectiveId, criterionId, summary, items) => {
      const found = voyageCriterion(openVoyage(locate(objectiveId).stored), criterionId);
      const claim = summary.trim();
      if (!claim || claim.length > MAX_RECORD_LINE) throw new ObjectiveStoreError("summary_format");
      if (!items.length || items.length > MAX_CRITERION_EVIDENCE) throw new ObjectiveStoreError("invalid_arguments");
      const files = items.flatMap((item) => "file" in item && !isVideo(item.file) ? [item.file] : []);
      // 움직이는 WebP(Fleet Record의 녹화)는 이미지로 저장하되 영상 기준도 채운다.
      const types = items.flatMap((item) => !("file" in item) ? [item.kind] : isVideo(item.file) ? ["video"] : item.file.mediaType === "text/plain" ? ["text"]
        : imageInfo(item.file.data)?.animated ? ["image", "video"] : ["image"]);
      if (found.evidence && !types.includes(found.evidence.type)) throw new ObjectiveStoreError("evidence_type_missing", undefined, { needs: found.evidence, hint: "Include the needed type, or consult if it cannot be produced." });
      try {
        const saved = sealBatch(objectiveId, objectiveId, files, (sealed) => {
          const videos = new Map<CriterionSealItem, SealedVideo>(items.flatMap((item) => {
            if (!("file" in item) || !isVideo(item.file)) return [];
            const { data, ...details } = item.file;
            const video: SealedVideo = { id: randomUUID(), ...details, ...(item.label?.trim() ? { label: item.label.trim() } : {}), capturedAt: now() };
            const file = videoFile(locate(objectiveId).commodoreId, objectiveId, video);
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            writeFileExclusive(file, data);
            return [[item, video] as const];
          }));
          return update(objectiveId, (current) => {
            voyageCriterion(openVoyage(current), criterionId);
            const freed = withoutSealed(current, [criterionId]);
            const base = { ...freed, evidence: [...(freed.evidence ?? []), ...sealed] };
            const over = [...sealedVideos(base), ...videos.values()].reduce((sum, entry) => sum + entry.bytes, 0) - RESULT_LIMITS.totalVideoBytes;
            if (over > 0) throw new ObjectiveStoreError("evidence_capacity", undefined, { bytesOver: over, hint: "Nothing in this call was saved." });
            const results = [...(base.results ?? [])];
            const resultIds: string[] = [];
            let next = 0;
            for (const item of items) {
              if (videos.has(item)) continue;
              const label = item.label?.trim() ? { label: item.label.trim() } : {};
              const input = resultChecked(() => checkedResultInput("file" in item ? { kind: "evidence", evidenceId: sealed[next++]!.evidenceId, ...label } : { kind: item.kind, url: item.url, ...label }));
              // 같은 PR·링크는 결과물 한 줄이다. 다른 기준이 이미 담았으면 그것을 함께 가리킨다.
              const shared = results.find((entry) => resultIdentity(entry) === resultIdentity(input));
              const result = shared ?? resultChecked(() => makeResult(base, input, {}));
              if (resultIds.includes(result.id)) throw new ObjectiveStoreError("result_exists");
              if (!shared) results.push(result);
              resultIds.push(result.id);
            }
            const seal = { at: now(), summary: claim, resultIds, ...(videos.size ? { videos: [...videos.values()] } : {}) };
            return { ...base, results: checkedResults(results), criteria: base.criteria!.map((entry) => entry.id !== criterionId ? entry
              : (({ returned: _returned, ...rest }) => ({ ...rest, met: claim, seal }))(entry)) };
          });
        }, (stored) => withoutSealed(stored, [criterionId]));
        return saved;
      } finally { cleanEvidence(objectiveId); }
    },
    criteriaReturn: (objectiveId, returns, by) => update(objectiveId, (stored) => {
      openVoyage(stored);
      if (!returns.length || new Set(returns.map((entry) => entry.criterionId)).size !== returns.length) throw new ObjectiveStoreError("invalid_arguments");
      return returns.reduce<StoredObjective>((current, { criterionId, reason }) => {
        const target = voyageCriterion(current, criterionId);
        if (!criterionSealed(target)) throw new ObjectiveStoreError("criterion_not_sealed", undefined, { criterionId });
        const next: StoredObjective = { ...current, criteria: current.criteria!.map((entry) => entry.id !== criterionId ? entry
          : (({ met: _met, ...rest }) => ({ ...rest, returned: { at: now(), by, reason: checkedReason(reason) } }))(entry)) };
        return criterionEdited(next, by, "recheck", target, checkedReason(reason));
      }, stored);
    }),
    criteriaChange(objectiveId, change, by) {
      const reason = checkedReason(change.reason);
      const added = change.add?.length ? checkedVoyageCriteria(change.add) : [];
      const touched = [...(change.change ?? []).map((entry) => entry.criterionId), ...(change.remove ?? [])];
      if ((!added.length && !touched.length) || new Set(touched).size !== touched.length) throw new ObjectiveStoreError("invalid_arguments");
      const changed = update(objectiveId, (stored) => {
        let next = openVoyage(stored);
        for (const id of change.remove ?? []) {
          const target = voyageCriterion(next, id);
          const freed = withoutSealed(next, [id]);
          next = criterionEdited({ ...freed, criteria: freed.criteria!.filter((entry) => entry.id !== id) }, by, "retire", target, reason);
        }
        for (const { criterionId, text, evidence } of change.change ?? []) {
          const target = voyageCriterion(next, criterionId);
          const wanted = checkedVoyageCriteria([{ text: text ?? target.text, evidence: evidence ?? target.evidence! }])[0]!;
          // 같은 문구로 고친 것은 변경이 아니다. 봉인도 그대로 둔다.
          if (wanted.text === target.text && isDeepStrictEqual(wanted.evidence, target.evidence)) continue;
          const freed = withoutSealed(next, [criterionId]);
          next = criterionEdited({ ...freed, criteria: freed.criteria!.map((entry) => entry.id !== criterionId ? entry : { id: entry.id, by: entry.by, ...wanted,
            revised: { at: now(), by, text: target.text, ...(target.evidence ? { evidence: target.evidence } : {}), reason } }) }, by, "revise", target, reason);
        }
        if (added.length) next = withAddedCriteria(next, added, by, reason);
        if (!next.criteria?.length) throw new ObjectiveStoreError("criteria_required", undefined, { hint: "Keep at least one criterion." });
        return next;
      });
      cleanEvidence(objectiveId);
      return changed;
    },
    voyageExtend: (objectiveId, criteria, context, by) => {
      const checked = checkedVoyageCriteria(criteria);
      return update(objectiveId, (stored) => {
        openVoyage(stored);
        const extensions = stored.extensions ?? [];
        const round = { n: extensions.length + 1, at: now(), by, context: context.trim(), missionIds: [], criterionIds: (stored.criteria ?? []).map((entry) => entry.id), previousHandoff: null };
        return withAddedCriteria(steerNoticed({ ...action(stored, by, "extend"), stoppedAt: undefined, extensions: [...extensions, round] }, by, context), checked, by, context.trim());
      });
    },

    missionAdd: (objectiveId, input, addOptions) => {
      const added = update(objectiveId, (stored) => {
      legacyBoard(stored);
      const known = new Set(stored.missions.map((mission) => mission.id));
      const prerequisites = (input.prerequisites ?? []).filter((id) => known.has(id)).map((id): StoredEdge => ({ id, ...(input.why?.[id] ? { why: input.why[id] } : {}) }));
      // 선행을 함께 준 추가는 이미 자리가 있다 — 미분류는 선행 없이 더한 사람의 임무뿐이다.
      const unplaced = addOptions?.unplaced === true && input.prerequisites === undefined;
      if (input.member && !(stored.members ?? []).some((member) => member.id === input.member)) throw new ObjectiveStoreError("unknown_member");
      const mission: StoredMission = { id: randomUUID(), ...(input.title ? { title: input.title } : {}), text: input.text, prerequisites, ...(input.member ? { member: input.member, assignmentTs: now() } : {}), ...(addOptions?.by && input.member !== undefined ? { memberBy: addOptions.by } : {}), ...(unplaced ? { unplaced: true as const } : {}), ...(addOptions?.by ? { by: addOptions.by } : {}) };
      // 새 일이 생겼다 — 앞선 충족 판단은 옛 보드에 대한 것이다.
      return withoutMet({ ...stored, missions: [...stored.missions, mission] });
      });
      if (input.member) assignmentNoted(objectiveId);
      return added;
    },

    missionPatch: (objectiveId, missionId, input, patchOptions) => {
      let assigned = false;
      let reopened = false;
      const patched = update(objectiveId, (stored) => {
      const { at, mission } = missionOf(stored, missionId);
      const known = new Set(stored.missions.map((candidate) => candidate.id));
      const why = (id: string) => input.why?.[id] ?? mission.prerequisites.find((edge) => edge.id === id)?.why;
      // 선행을 정하면(빈 배열도) 자리가 정해진 것이다.
      const base = input.prerequisites !== undefined ? placed(mission) : mission;
      const prerequisites = input.prerequisites !== undefined
        ? input.prerequisites.filter((id) => known.has(id) && id !== missionId).map((id) => ({ id, ...(why(id) ? { why: why(id)! } : {}) }))
        : input.why ? mission.prerequisites.map((edge) => ({ id: edge.id, ...(why(edge.id) ? { why: why(edge.id)! } : {}) })) : mission.prerequisites;
      if (input.member && !(stored.members ?? []).some((member) => member.id === input.member)) throw new ObjectiveStoreError("unknown_member");
      const memberChanged = input.member !== undefined && (input.member ?? undefined) !== mission.member;
      const drafted: StoredMission = {
        ...base,
        prerequisites,
        ...(input.text !== undefined ? { text: input.text } : {}),
        ...(input.title !== undefined ? { title: input.title ?? undefined } : {}),
        ...(input.done !== undefined ? { done: input.done ? true as const : undefined } : {}),
        ...(input.member !== undefined ? { member: input.member ?? undefined, memberBy: patchOptions?.by } : {}),
      };
      if (memberChanged && input.member) assigned = true;
      // 다시 연 배정 임무는 침묵이 새로 시작된다. 마지막 대상이 끝나 감시가 멈춘 뒤에도 깨움을 다시 건다.
      if (input.done === false && mission.done && (input.member !== undefined ? input.member : mission.member)) reopened = true;
      const next: StoredMission = !memberChanged ? drafted : input.member ? { ...withoutAssignment(drafted), assignmentTs: now() } : withoutAssignment(drafted);
      const replaced = replaceMission(stored, at, next);
      // 끝난 임무를 되돌리면 새 일이다 — 충족 판단을 거둔다.
      return input.done === false && mission.done ? withoutMet(action(replaced, patchOptions?.by ?? "commander", "mission-reopened", { targetId: missionId })) : replaced;
      });
      if (assigned || reopened) assignmentNoted(objectiveId);
      return patched;
    },

    noteAssignments(objectiveId, memberIds) {
      let stamped = false;
      const ids = new Set(memberIds);
      update(objectiveId, (stored) => {
        const at = now();
        let changed = false;
        const missions = stored.missions.map((mission) => {
          if (!mission.member || !ids.has(mission.member) || mission.assignmentTs !== undefined) return mission;
          changed = true;
          stamped = true;
          return { ...mission, assignmentTs: at };
        });
        return changed ? { ...stored, missions } : stored;
      }, false);
      if (stamped) assignmentNoted(objectiveId);
    },

    reportWokenFor(objectiveId, missionId) {
      try { return locate(objectiveId).stored.missions.find((mission) => mission.id === missionId)?.quietWokenFor; }
      catch { return undefined; }
    },
    setStopped: (objectiveId, stopped) => update(objectiveId, (stored) => {
      if (!stopped) return stored.stoppedAt === undefined ? stored : { ...stored, stoppedAt: undefined };
      return { ...stored, stoppedAt: now() };
    }, false),
    markReportWake(objectiveId, missionId, since) {
      update(objectiveId, (stored) => {
        const at = stored.missions.findIndex((mission) => mission.id === missionId);
        const mission = at < 0 ? undefined : stored.missions[at];
        if (!mission || mission.quietWokenFor === since) return stored;
        return replaceMission(stored, at, { ...mission, quietWokenFor: since });
      }, false);
    },

    missionDone: (objectiveId, missionId, lines, rawResults = [], finish) => sealBatch(objectiveId, objectiveId, finish?.files?.map(({ file }) => file) ?? [], (sealed) => update(objectiveId, (current) => {
      const stored = sealed.length ? { ...current, evidence: [...(current.evidence ?? []), ...sealed] } : current;
      if (finish?.marks?.length) {
        if (stored.criteriaProposals?.length) throw new ObjectiveStoreError("criteria_pending");
        if (stored.edited) throw new ObjectiveStoreError("board_changed");
      }
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      const { at, mission } = missionOf(stored, missionId);
      const parsed = completionResultsSchema.safeParse([...rawResults, ...sealed.map(({ evidenceId }, index) => ({ ...finish?.files?.[index]?.metadata, kind: "evidence", evidenceId }))]);
      if (!parsed.success) throw new ObjectiveStoreError("invalid_arguments");
      const identities = new Set<string>();
      const added = parsed.data.map((raw, index) => {
        const input = resultChecked(() => checkedResultInput({ ...raw, sourceMissionId: missionId }));
        assertResultTarget(stored, input);
        const identity = resultIdentity(input);
        if (identities.has(identity)) throw new ObjectiveStoreError("result_exists");
        identities.add(identity);
        return resultChecked(() => makeResult(stored, input, { resultIndex: index }));
      });
      const results = added.length ? checkedResults([...(stored.results ?? []), ...added]) : stored.results;
      const records = mission.records ?? [];
      const record: StoredRecord = { id: randomUUID(), at: now(), lines: [...lines] };
      const kept = [...records, record].slice(-MAX_RECORDS);
      // 밀려난 기록만큼 읽은 수도 줄인다 — 남은 기록 중 안 읽은 것이 그대로 안 읽은 것으로 남는다.
      const seen = Math.max(0, Math.min(mission.seen ?? 0, records.length) - (records.length + 1 - kept.length));
      let next = replaceMission({ ...stored, results }, at, { ...mission, done: true, records: kept, seen });
      for (const mark of finish?.marks ?? []) next = marked(next, mark.id, mark.evidence);
      // 기준이나 임무가 남았거나 보드·제안 대기가 있을 때 handOff: true가 와도 임무 기록은 저장하고 인계만 건너뛴다.
      return finish?.handOff && !next.criteriaProposals?.length && !next.edited && awaitingHandoff(next)
        ? handedOff(next, { by: "commander" })
        : next;
    })),

    missionSeen: (objectiveId, missionId) => update(objectiveId, (stored) => {
      const { at, mission } = missionOf(stored, missionId);
      const count = mission.records?.length ?? 0;
      return (mission.seen ?? 0) === count ? stored : replaceMission(stored, at, { ...mission, seen: count });
    }, false),

    missionRemove: (objectiveId, missionId) => update(objectiveId, (stored) => {
      missionOf(stored, missionId);
      return { ...stored, missions: stored.missions.filter((mission) => mission.id !== missionId).map((mission) => withoutEdge(mission, missionId)) };
    }),

    memberAdd: (objectiveId, input, by, markEdited = false) => update(objectiveId, (stored) => {
      if ((stored.members?.length ?? 0) >= MAX_MEMBERS) throw new ObjectiveStoreError("too_many_members");
      const launch = canonicalStoredLaunch(input.launch);
      const member: StoredMember = {
        id: randomUUID(), role: input.role.trim(), ...(input.brief ? { brief: input.brief } : {}),
        ...(launch ? { launch } : {}), launchBy: typeof by === "object" && by.kind === "commodore" ? "commodore" : "human", by,
      };
      // 웹과 앱은 solo에서 구성원을 숨긴다. 다른 모드와 모드 없는 옛 목표는 그대로 둔다.
      const next = { ...stored, ...(stored.executionMode === "solo" ? { executionMode: "members" as const } : {}), members: [...(stored.members ?? []), member] };
      return markEdited ? editedStored(next, ["members"], by) : next;
    }),
    memberPatch: (objectiveId, memberId, patch) => update(objectiveId, (stored) => {
      if (!(stored.members ?? []).some((member) => member.id === memberId)) throw new ObjectiveStoreError("unknown_member");
      return { ...stored, members: stored.members!.map((member) => member.id === memberId ? {
        ...member, ...(patch.role !== undefined ? { role: patch.role.trim() } : {}),
        ...(patch.brief !== undefined ? { brief: patch.brief || undefined } : {}),
        ...(patch.launch !== undefined ? { launch: canonicalStoredLaunch(patch.launch ?? undefined), launchBy: "human" as const } : {}),
      } : member) };
    }),
    memberLaunchState: (objectiveId, memberId, patch) => update(objectiveId, (stored) => {
      const target = (stored.members ?? []).find((member) => member.id === memberId);
      if (!target) throw new ObjectiveStoreError("unknown_member");
      const { next: _next, launch: _launch, ...rest } = target;
      const value = <K extends "launch" | "next">(key: K) => (patch[key] !== undefined ? patch[key] : target[key]) ?? undefined;
      const launch = canonicalStoredLaunch(value("launch")), next = canonicalStoredNext(value("next"));
      const changed: StoredMember = { ...rest, ...(launch ? { launch } : {}), ...(patch.launchBy ? { launchBy: patch.launchBy } : {}), ...(next ? { next } : {}) };
      if (JSON.stringify(changed) === JSON.stringify(target)) return stored;
      return { ...stored, members: stored.members!.map((member) => (member.id === memberId ? changed : member)) };
    }),
    storedMember(objectiveId, memberId) {
      try {
        const member = (locate(objectiveId).stored.members ?? []).find((candidate) => candidate.id === memberId);
        return member ? { ...member, launchBy: member.launchBy ?? "human", ...(member.next ? { next: storedNext(member.next) ?? undefined } : {}) } : null;
      } catch { return null; }
    },
    commanderLaunchState: (objectiveId, patch) => update(objectiveId, (stored) => {
      const next = canonicalStoredNext(patch.next !== undefined ? patch.next : stored.commanderNext) ?? undefined;
      if (JSON.stringify(next ?? null) === JSON.stringify(stored.commanderNext ?? null)) return stored;
      const { commanderNext: _commanderNext, ...rest } = stored;
      return next ? { ...rest, commanderNext: next } : rest;
    }, false),
    storedCommanderNext(objectiveId) {
      try { return storedNext(locate(objectiveId).stored.commanderNext); }
      catch { return null; }
    },
    memberRemove(objectiveId, memberId) {
      const found = locate(objectiveId).stored;
      const removed = (found.members ?? []).find((member) => member.id === memberId);
      if (!removed) throw new ObjectiveStoreError("unknown_member");
      const missionIds = found.missions.filter((mission) => mission.member === memberId).map((mission) => mission.id);
      const objective = update(objectiveId, (stored) => ({ ...stored, members: stored.members?.filter((member) => member.id !== memberId), missions: stored.missions.map((mission) => mission.member === memberId ? { ...withoutAssignment(mission), member: undefined, memberBy: undefined } : mission) }));
      return { objective, removed, missionIds };
    },

    edgeToggle(objectiveId, from, to, why, desired) {
      let linked = false, changed = false;
      const objective = update(objectiveId, (stored) => {
        missionOf(stored, from);
        const { at, mission } = missionOf(stored, to);
        const exists = mission.prerequisites.some((edge) => edge.id === from);
        linked = desired ?? !exists;
        // 끌기의 잇기와 팝업의 끊기는 명시적 의도다. 오래된 화면·중복 요청도 반대 동작으로 바뀌지 않는다.
        if (linked === exists) return stored;
        changed = true;
        // 사람이 간선을 직접 이으면 양 끝 모두 자리가 정해진 것으로 본다 — 끊는 것은 자리를 되돌리지 않는다.
        if (!linked) return replaceMission(stored, at, withoutEdge(mission, from));
        const fromAt = stored.missions.findIndex((candidate) => candidate.id === from);
        const withFrom = replaceMission(stored, fromAt, placed(stored.missions[fromAt]!));
        return replaceMission(withFrom, at, { ...placed(mission), prerequisites: [...mission.prerequisites, { id: from, why: why ?? "human" }] });
      });
      return { objective, linked, changed };
    },

    plan: (objectiveId, input) => {
      const planned = update(objectiveId, (current) => {
      // 목표 제목은 편성·기준을 바꾸지 않는다. 계획이 저장될 때만 제목 확인도 함께 기록한다.
      const stored = onlyTitleEdited(current) ? { ...current, edited: undefined } : current;
      if (input.criteria !== undefined && !stored.criteriaOpen) throw new ObjectiveStoreError("criteria_not_planning");
      // 기준만 — 임무·구성원·충족 근거는 이 쓰기에서 바꾸지 않는다. 빈 호출은 거절한다.
      const lineup = input.missions;
      if (lineup === undefined) {
        if (input.criteria === undefined) throw new ObjectiveStoreError("invalid_arguments");
        return { ...stored, criteriaProposals: proposalsOf(stored, input.criteria) };
      }
      // 검증과 편성 변경은 한 번의 update 안에서 끝난다 — 실패하면 기준 제안도 임무도 바뀌지 않는다.
      const proposals = input.criteria === undefined ? stored.criteriaProposals : proposalsOf(stored, input.criteria);
      const members = stored.members ?? [];
      const resolve = (reference: string | undefined): string | undefined => {
        if (!reference) return undefined;
        const byId = members.find((entry) => entry.id === reference);
        if (byId) return byId.id;
        // 같은 역할 이름의 구성원이 둘 이상이면 어느 쪽인지 고르지 않는다 — 첫 번째로 풀면 나머지는 임무를 받지 못한다.
        const byRole = members.filter((entry) => entry.role === reference);
        if (byRole.length > 1) throw new ObjectiveStoreError("ambiguous_member", undefined, { hint: "Members share this role; name one by id.", members: byRole.map((entry) => entry.id) });
        if (!byRole[0]) throw new ObjectiveStoreError("unknown_member");
        return byRole[0].id;
      };
      // 사람의 임무는 배치 뒤에도 보존한다. 옛 미분류 레코드도 이번 쓰기부터 출처를 굳힌다.
      const kept = stored.missions.filter((mission) => mission.done || mission.unplaced || (mission.by !== undefined && mission.by !== "commander") || !!mission.records?.length || (mission.memberBy !== undefined && mission.memberBy !== "commander"))
        .map((mission) => mission.unplaced && !mission.by ? { ...mission, by: "human" as const } : mission);
      const same = (text: string) => text.trim().toLowerCase();
      if (kept.some((mission) => lineup.some((planned) => same(planned.text) === same(mission.text)))) throw new ObjectiveStoreError("mission_kept");
      const keptIds = new Set(kept.map((mission) => mission.id));
      const freshIds = lineup.map(() => randomUUID());
      const fresh: StoredMission[] = lineup.map((mission, ix) => {
        const prerequisites: StoredEdge[] = [];
        for (const edge of mission.prerequisites ?? []) {
          // missionId 는 유지되는 기존 임무, n 은 이 계획 안의 1-based 임무 번호.
          const at = edge.n === undefined ? undefined : edge.n - 1;
          const targetId = edge.missionId && keptIds.has(edge.missionId) ? edge.missionId : at !== undefined && at !== ix ? freshIds[at] : undefined;
          if (!targetId || prerequisites.some((entry) => entry.id === targetId)) continue;
          prerequisites.push({ id: targetId, ...(edge.why ? { why: edge.why } : {}) });
        }
        const member = resolve(mission.member);
        return { id: freshIds[ix]!, ...(mission.title ? { title: mission.title } : {}), text: mission.text, prerequisites, ...(member ? { member, assignmentTs: now() } : {}) };
      });
      return withoutMet({ ...stored, criteriaProposals: proposals, missions: [...kept.map((mission) => ({ ...mission, prerequisites: mission.prerequisites.filter((edge) => keptIds.has(edge.id)) })), ...fresh] });
      });
      if (input.missions?.some((mission) => mission.member)) assignmentNoted(objectiveId);
      return planned;
    },

    setPlanning: (objectiveId, planning) => update(objectiveId, (stored) => (!!stored.planning === planning ? stored : { ...stored, planning: planning ? true as const : undefined })),
    recordStage: (objectiveId, stage, by) => update(objectiveId, (stored) => {
      const commenced = stage === "commenced" || stored.commenced === true;
      const base = stage === "commenced" ? withoutSwarmReport(stored) : stored;
      const staged = base.enlisted === true && commenced === (base.commenced === true) ? base : { ...base, enlisted: true, ...(commenced ? { commenced: true as const } : {}) };
      if (!by) return staged;
      return stage === "commenced" ? { ...action(staged, by, "commence"), commencedBy: by } : action(staged, by, "plan");
    }),
    personHold(objectiveId, { target, reason, by }) {
      return update(objectiveId, (stored) => {
        if (stored.removed) throw new ObjectiveStoreError("objective_removed");
        const hold: StoredPersonHold = { target, reason: reason.trim(), at: now(), by: { kind: "commodore", commodoreId: by.commodoreId } };
        if (!hold.reason || hold.reason.length > MAX_PERSON_HOLD_REASON) throw new ObjectiveStoreError("invalid_reason");
        // 진행 중의 후속 후보는 모이기만 한다 — 넘길 판단은 검토 대기에 선다.
        if (target === "followup" && !followupsJudgeable(holdSubject(stored))) throw new ObjectiveStoreError("not_in_review", undefined, { hint: FOLLOWUPS_AT_REVIEW_HINT });
        if (!heldItemStands(holdSubject(stored), hold)) throw new ObjectiveStoreError("nothing_to_hand");
        return withHold(stored, hold);
      });
    },
    personHoldReturn: (objectiveId, target, by, annotation = "") => update(objectiveId, (stored) => {
      const hold = holdOf(stored, target);
      if (!hold) throw new ObjectiveStoreError("not_held");
      if (annotation.length > MAX_RETURN_ANNOTATION) throw new ObjectiveStoreError("annotation_too_long");
      return withHold(stored, { ...hold, settled: { at: now(), by, outcome: "returned", ...(annotation.trim() ? { annotation } : {}) } });
    }),
    personHoldsAnswered: (objectiveId, before, by, ended = []) => update(objectiveId, (stored) => {
      const subject = holdSubject(stored);
      let next = stored;
      for (const earlier of before) {
        const hold: StoredPersonHold = { target: earlier.target, ...(earlier.requestId ? { requestId: earlier.requestId } : {}), reason: earlier.reason, at: earlier.at, by: earlier.by };
        if (earlier.settled || (!ended.includes(hold.target) && heldItemStands(subject, hold))) continue;
        const present = next.personHolds?.find((entry) => entry.target === hold.target);
        if (present && present.at !== hold.at) continue;
        next = withHold(next, { ...hold, settled: { at: now(), by, outcome: "answered" } });
      }
      return next;
    }),
    setCriteriaOpen: (objectiveId, open) => update(objectiveId, (stored) => (!!stored.criteriaOpen === open ? stored : { ...stored, criteriaOpen: open ? true as const : undefined })),
    clearMet: (objectiveId, by, steerContext) => update(objectiveId, (stored) => {
      const cleared = withoutSwarmReport(stored);
      const base = by ? action(cleared, by, "steer") : cleared;
      return withoutMet(by ? steerNoticed(base, by, steerContext) : base);
    }),
    steerNotices: (objectiveId) => {
      try { return locate(objectiveId).stored.steerNotices ?? []; }
      catch { return []; }
    },

    setEdited(objectiveId, kinds, by = "human") {
      return update(objectiveId, (stored) => {
        if (kinds === null) return stored.edited ? { ...stored, edited: undefined } : stored;
        if (kinds.length === 0) return stored;
        // 보드 편집은 옛 보드를 전제로 한 결정 요청을 거둔다.
        return editedStored(stored, kinds, by);
      }, kinds !== null);
    },

    criterionAdd: (objectiveId, text, by) => update(objectiveId, (stored) => {
      legacyBoard(stored);
      const criteria = stored.criteria ?? [];
      if (criteria.length >= MAX_CRITERIA) throw new ObjectiveStoreError("too_many_criteria");
      return { ...stored, criteria: [...criteria, { id: randomUUID(), text: text.trim(), by }] };
    }),
    criterionPatch: (objectiveId, criterionId, text) => update(objectiveId, (stored) => {
      legacyBoard(stored);
      const criteria = stored.criteria ?? [];
      const target = criteria.find((entry) => entry.id === criterionId);
      if (!target) throw new ObjectiveStoreError("unknown_criterion");
      const nextText = text.trim();
      if (target.text === nextText) return stored;
      // 문구가 바뀐 기준의 충족 근거는 옛 문구에 대한 것이다 — 그 기준만 미충족으로 돌린다.
      // 그 기준을 겨냥한 제안도 옛 문구에 대한 것이다. 남겨 두면 승인이 사람이 고친 최신 문구를 덮는다.
      return { ...stored, criteria: criteria.map((entry) => (entry.id === criterionId ? { id: entry.id, text: nextText, by: entry.by } : entry)), criteriaProposals: stored.criteriaProposals?.filter((proposal) => proposal.target !== criterionId) };
    }),
    criterionRemove: (objectiveId, criterionId) => update(objectiveId, (stored) => {
      legacyBoard(stored);
      const criteria = stored.criteria ?? [];
      if (!criteria.some((entry) => entry.id === criterionId)) throw new ObjectiveStoreError("unknown_criterion");
      return { ...stored, criteria: criteria.filter((entry) => entry.id !== criterionId), criteriaProposals: stored.criteriaProposals?.filter((proposal) => proposal.target !== criterionId) };
    }),
    criterionMet: (objectiveId, criterionId, evidence) => update(objectiveId, (stored) => marked(legacyBoard(stored), criterionId, evidence)),
    proposalApprove: (objectiveId, proposalId, by = "human") => update(objectiveId, (stored) => {
      const proposal = stored.criteriaProposals?.find((entry) => entry.id === proposalId);
      if (!proposal) throw new ObjectiveStoreError("unknown_proposal");
      const next = action(withoutDecisionRequest(approve(stored, proposal)), by, "criteria-approved", { targetId: proposal.id, proposal });
      return { ...next, criteriaProposals: stored.criteriaProposals?.filter((entry) => entry.id !== proposalId) };
    }),
    proposalsApproveAll: (objectiveId, by = "human") => update(objectiveId, (stored) => {
      if (!stored.criteriaProposals?.length) return stored;
      const next = withoutDecisionRequest(stored.criteriaProposals.reduce((current, proposal) => action(approve(current, proposal), by, "criteria-approved", { targetId: proposal.id, proposal }), stored));
      return { ...next, criteriaProposals: undefined };
    }),
    proposalReject: (objectiveId, proposalId, by = "human") => update(objectiveId, (stored) => {
      const proposal = stored.criteriaProposals?.find((entry) => entry.id === proposalId);
      if (!proposal) throw new ObjectiveStoreError("unknown_proposal");
      return { ...action(stored, by, "criteria-rejected", { targetId: proposalId, proposal }), criteriaProposals: stored.criteriaProposals!.filter((entry) => entry.id !== proposalId) };
    }),
    proposalAnnotate: (objectiveId, proposalId, annotation, by = "human") => update(objectiveId, (stored) => {
      if (!stored.criteriaProposals?.some((entry) => entry.id === proposalId)) throw new ObjectiveStoreError("unknown_proposal");
      if (annotation.length > 300) throw new ObjectiveStoreError("annotation_too_long");
      return { ...stored, criteriaProposals: stored.criteriaProposals.map((entry) => entry.id === proposalId ? { ...entry, annotation: annotation.trim() || undefined, annotationBy: annotation.trim() ? by : undefined } : entry) };
    }),

    resultUpdate(objectiveId, resultId, patch) {
      const objective = update(objectiveId, (stored) => {
        if (stored.done) throw new ObjectiveStoreError("objective_done");
        const previous = stored.results?.find((entry) => entry.id === resultId);
        if (!previous) throw new ObjectiveStoreError("unknown_result");
        const input = resultChecked(() => patchedResultInput(previous, patch));
        const changed = resultChecked(() => makeResult(stored, input, { previous }));
        assertResultTarget(stored, changed, previous);
        const retired = previous.kind === "evidence" && changed.kind === "evidence" && previous.evidenceId !== changed.evidenceId ? previous.evidenceId : null;
        return { ...stored, ...(retired ? { evidence: stored.evidence?.filter((entry) => entry.evidenceId !== retired) } : {}), results: checkedResults(stored.results!.map((entry) => entry.id === resultId ? changed : entry)) };
      });
      cleanEvidence(objectiveId);
      return objective;
    },
    resultRemove(objectiveId, resultId) {
      const objective = update(objectiveId, (stored) => {
        if (stored.done) throw new ObjectiveStoreError("objective_done");
        const previous = stored.results?.find((entry) => entry.id === resultId);
        if (!previous) throw new ObjectiveStoreError("unknown_result");
        return { ...stored, ...(previous.kind === "evidence" ? { evidence: stored.evidence?.filter((entry) => entry.evidenceId !== previous.evidenceId) } : {}), results: stored.results!.filter((entry) => entry.id !== resultId) };
      });
      cleanEvidence(objectiveId);
      return objective;
    },

    resultObserved(objectiveId, resultId, url, raw) {
      const parsed = prObservationSchema.safeParse(raw);
      if (!parsed.success) throw new ObjectiveStoreError("invalid_pr_observation");
      try {
        const { commodoreId, stored, node } = locate(objectiveId);
        const previous = stored.results?.find((entry) => entry.id === resultId);
        if (previous?.kind !== "pr" || previous.url !== url || isDeepStrictEqual(previous.observation, parsed.data)) return;
        const { checkedAt: beforeAt, stale: _beforeStale, ...before } = previous.observation;
        const { checkedAt: afterAt, stale: _afterStale, ...after } = parsed.data;
        const freshnessOnly = isDeepStrictEqual(before, after) && (beforeAt === afterAt || parsed.data.state === "error");
        const changed = { ...stored, results: stored.results!.map((entry) => entry.id === resultId ? { ...previous, observation: parsed.data } : entry) };
        if (freshnessOnly) {
          // 조회 시작의 stale과 같은 실패의 시각은 이번 프로세스의 관측이다. 화면에는 최신 값을 보내되
          // 재기동 때는 마지막 영속 관측에서 즉시 다시 조회한다. 성공·오류 내용 변경은 아래에서 저장한다.
          load(commodoreId).set(objectiveId, changed);
          options.emit({ op: "upsert", commodoreId, objectiveId, objective: project(changed, node) }, "pr-observation");
        } else update(objectiveId, () => changed, false, "pr-observation");
      } catch (error) {
        // 조회 중 사라진 목표를 되살리거나 그 레코드를 새로 만들지 않는다.
        if (!(error instanceof ObjectiveStoreError && error.code === "unknown_objective")) throw error;
      }
    },

    evidenceRemaining(objectiveId) {
      const { stored } = locate(objectiveId);
      const live = liveEvidence(stored);
      const attached = linkedEvidenceIds(stored).size;
      // 새 파일은 먼저 봉인하고 이어서 연결한다. 대기 중인 봉인도 저장 공간을 쓴다.
      return {
        files: Math.min(RESULT_LIMITS.count - (stored.results?.length ?? 0), RESULT_LIMITS.evidenceCount - attached, RESULT_LIMITS.pendingEvidence - (live.length - attached)),
        bytes: RESULT_LIMITS.totalEvidenceBytes - live.reduce((sum, entry) => sum + entry.bytes, 0),
      };
    },
    evidenceSeal(objectiveId, ownerObjectiveId, input) {
      return sealBatch(objectiveId, ownerObjectiveId, [input], (sealed) => {
        update(objectiveId, (current) => ({ ...current, evidence: [...(current.evidence ?? []), ...sealed] }));
        const { ownerObjectiveId: _owner, ...metadata } = sealed[0]!;
        return metadata;
      });
    },
    async evidenceRead(objectiveId, resultId) {
      const { commodoreId, stored } = locate(objectiveId);
      const result = stored.results?.find((entry) => entry.id === resultId);
      if (result?.kind !== "evidence") throw new ObjectiveStoreError("unknown_evidence");
      const metadata = stored.evidence?.find((entry) => entry.evidenceId === result.evidenceId);
      if (!metadata) throw new ObjectiveStoreError("unknown_evidence");
      const file = evidenceFile(commodoreId, objectiveId, metadata);
      const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      try {
        const before = await handle.stat({ bigint: true });
        if (!before.isFile() || before.nlink !== 1n || before.size !== BigInt(metadata.bytes)) throw new ObjectiveStoreError("invalid_evidence");
        const data = Buffer.alloc(metadata.bytes);
        let offset = 0;
        while (offset < data.length) { const { bytesRead } = await handle.read(data, offset, data.length - offset, offset); if (!bytesRead) throw new ObjectiveStoreError("invalid_evidence"); offset += bytesRead; }
        const after = await handle.stat({ bigint: true });
        if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || createHash("sha256").update(data).digest("hex") !== metadata.sha256) throw new ObjectiveStoreError("invalid_evidence");
        // 응답 전에 참조가 바뀌면 옛 bytes를 새 결과물의 파일인 것처럼 보내지 않는다.
        const current = locate(objectiveId).stored.results?.find((entry) => entry.id === resultId);
        if (current?.kind !== "evidence" || current.evidenceId !== metadata.evidenceId) throw new ObjectiveStoreError("unknown_evidence");
        const { ownerObjectiveId: _owner, ...publicMetadata } = metadata;
        return { data, metadata: publicMetadata };
      } finally { await handle.close(); }
    },
    sealedVideo(objectiveId, videoId) {
      const { commodoreId, stored } = locate(objectiveId);
      const video = sealedVideos(stored).find((entry) => entry.id === videoId);
      return video ? { file: videoFile(commodoreId, objectiveId, video), video } : null;
    },
    evidenceCollect() { for (const objective of store.all()) cleanEvidence(objective.id); },

    attachmentAdd(objectiveId, input) {
      const { commodoreId, stored } = locate(objectiveId);
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      return withAttachmentFiles(commodoreId, objectiveId, stored.attachments ?? [], [input], (attachments) => ({
        objective: update(objectiveId, (current) => ({ ...current, attachments: [...attachments] })), attachment: attachments.at(-1)!,
      }));
    },

    briefEdit(objectiveId, note, inputs, by) {
      const { commodoreId, stored } = locate(objectiveId);
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      if (note.length > MAX_NOTE) throw new ObjectiveStoreError("invalid_request");
      if (note === stored.note && inputs.length === 0) return project(stored, sessionRecord(objectiveId));
      return withAttachmentFiles(commodoreId, objectiveId, stored.attachments ?? [], inputs, (attachments) => update(objectiveId, (current) =>
        editedStored({ ...current, note, attachments: [...attachments] }, ["note"], by)));
    },

    attachmentRemove(objectiveId, attachmentId) {
      const { commodoreId, stored } = locate(objectiveId);
      const target = (stored.attachments ?? []).find((entry) => entry.id === attachmentId);
      if (!target) throw new ObjectiveStoreError("unknown_attachment");
      const objective = update(objectiveId, (current) => ({ ...current, attachments: (current.attachments ?? []).filter((entry) => entry.id !== attachmentId) }));
      try { fs.rmSync(fileOf(commodoreId, objectiveId, target), { force: true }); } catch { /* 이미 없으면 그만 */ }
      return objective;
    },

    attachmentPath: (objective, attachment) => fileOf(objective.commodoreId, objective.id, attachment),

    followupAdd: (objectiveId, body) => update(objectiveId, (stored) => {
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      const followups = stored.followups ?? [];
      if (followups.filter((candidate) => candidate.state !== "discarded").length >= MAX_FOLLOWUPS) throw new ObjectiveStoreError("too_many_followups");
      assertMission(stored, body.fromMission);
      assertObservable(body.evidence);
      const at = now();
      return { ...stored, followups: [...followups, { id: randomUUID(), rev: 1, state: "open", ...body, at, updatedAt: at }] };
    }),
    followupRevise: (objectiveId, candidateId, patch) => update(objectiveId, (stored) => {
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      const target = openFollowup(stored, candidateId);
      if (patch.fromMission !== undefined) assertMission(stored, patch.fromMission);
      if (patch.evidence !== undefined) assertObservable(patch.evidence);
      const next: StoredFollowup = { ...target, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)), rev: target.rev + 1, updatedAt: now() };
      return { ...stored, followups: (stored.followups ?? []).map((candidate) => (candidate.id === candidateId ? next : candidate)) };
    }),
    followupWithdraw: (objectiveId, candidateId) => update(objectiveId, (stored) => {
      if (stored.done) throw new ObjectiveStoreError("objective_done");
      openFollowup(stored, candidateId);
      return { ...stored, followups: (stored.followups ?? []).filter((candidate) => candidate.id !== candidateId) };
    }),
    followupDiscard: (objectiveId, candidateId, by = "human") => update(objectiveId, (stored) => {
      const target = (stored.followups ?? []).find((candidate) => candidate.id === candidateId);
      if (!target) throw new ObjectiveStoreError("unknown_followup");
      if (target.state === "discarded") return stored;
      if (target.state !== "open") throw new ObjectiveStoreError("followup_locked");
      const at = now();
      // 흔적은 제목·요약·시각만 — 브리핑·근거는 남기지 않는다. 넘치면 오래된 흔적부터 정리한다.
      const trace: StoredFollowup = { id: target.id, rev: target.rev, state: "discarded", title: target.title, summary: target.summary, userImpact: "", fromMission: target.fromMission, brief: "", evidence: [], at: target.at, updatedAt: at, discardedAt: at, discardedBy: by };
      let followups = (stored.followups ?? []).map((candidate) => (candidate.id === candidateId ? trace : candidate));
      const traces = followups.filter((candidate) => candidate.state === "discarded");
      if (traces.length > MAX_FOLLOWUP_DISCARDED) {
        const drop = new Set(traces.sort((a, b) => (a.discardedAt ?? 0) - (b.discardedAt ?? 0)).slice(0, traces.length - MAX_FOLLOWUP_DISCARDED).map((candidate) => candidate.id));
        followups = followups.filter((candidate) => !drop.has(candidate.id));
      }
      return { ...action(stored, by, "followup-discarded", { targetId: candidateId }), followups };
    }),

    completeWithFollowups(objectiveId, selection, by = "human") {
      let fresh = false;
      const objective = update(objectiveId, (stored) => {
        const batches = stored.followupBatches ?? [];
        if (stored.done) {
          if (batches.some((batch) => batch.id === selection.batchId)) return stored;
          throw new ObjectiveStoreError("objective_done");
        }
        assertReviewable(stored);
        if (batches.some((batch) => batch.id === selection.batchId)) throw new ObjectiveStoreError("followup_changed");
        fresh = true;
        return foldBatches({
          ...action(action(withoutDecisionRequest(stored), by, "complete"), by, "followup-selected", { targetId: selection.batchId }),
          done: { at: now(), by }, planning: undefined, criteriaOpen: undefined, extensionActive: undefined, lifecycleIntent: undefined,
          ...selectedBatch(stored, selection, by),
        });
      });
      return { objective, fresh };
    },

    followupAdopt(objectiveId, selection, by = "human") {
      let fresh = false;
      const objective = update(objectiveId, (stored) => {
        if (stored.removed) throw new ObjectiveStoreError("objective_removed");
        if ((stored.followupBatches ?? []).some((batch) => batch.id === selection.batchId)) return stored;
        if (!followupsJudgeable(holdSubject(stored))) throw new ObjectiveStoreError("not_in_review", undefined, { hint: FOLLOWUPS_AT_REVIEW_HINT });
        if (!selection.followups.length) throw new ObjectiveStoreError("invalid_request");
        fresh = true;
        return foldBatches({ ...action(stored, by, "followup-selected", { targetId: selection.batchId }), ...selectedBatch(stored, selection, by) });
      });
      return { objective, fresh };
    },

    followupSettle: (objectiveId, batchId, candidateId, next) => update(objectiveId, (stored) => {
      const { batch, entry } = batchItem(stored, batchId, candidateId);
      const settled = next.state !== "creating";
      const updated: StoredFollowupItem = {
        candidateId: entry.candidateId, rev: entry.rev, snapshot: entry.snapshot, state: next.state,
        ...(next.objectiveId ?? entry.objectiveId ? { objectiveId: next.objectiveId ?? entry.objectiveId } : {}),
        ...(next.error ? { error: next.error } : {}),
        attempts: entry.attempts + (next.attempted ? 1 : 0),
        ...(settled ? { settledAt: now() } : {}),
      };
      if (updated.state === entry.state && updated.objectiveId === entry.objectiveId && updated.error === entry.error && updated.attempts === entry.attempts) return stored;
      // 끝난 항목의 후보는 목록에서 빠진다(배치에 남는다). 포기한 항목의 후보는 같은 rev 의 open 으로 돌아간다.
      const followups = updated.state === "created" || updated.state === "deleted"
        ? (stored.followups ?? []).filter((candidate) => candidate.id !== candidateId)
        : updated.state === "abandoned"
          ? (stored.followups ?? []).map((candidate) => { if (candidate.id !== candidateId) return candidate; const { batchId: _batch, ...rest } = candidate; return { ...rest, state: "open" as const }; })
          : stored.followups;
      return foldBatches({ ...stored, followups, followupBatches: replaceItem(stored, batch, updated) });
    }),
    followupRetry: (objectiveId, batchId, candidateId) => update(objectiveId, (stored) => {
      const { batch, entry } = batchItem(stored, batchId, candidateId);
      if (entry.state === "creating") return stored;
      if (entry.state !== "failed" && entry.state !== "confirming") throw new ObjectiveStoreError("followup_settled");
      const { error: _error, settledAt: _settled, ...rest } = entry;
      return { ...stored, followupBatches: replaceItem(stored, batch, { ...rest, state: "creating" }) };
    }),
    followupAbandon(objectiveId, batchId, candidateId) {
      const current = store.find(objectiveId);
      const entry = current?.followupBatches.find((batch) => batch.id === batchId)?.items.find((candidate) => candidate.candidateId === candidateId);
      if (!current || !entry) throw new ObjectiveStoreError("unknown_followup");
      if (entry.state === "abandoned") return current;
      // 결과가 확정되지 않은 항목(confirming)은 포기하지 않는다 — 만들어졌을 수 있다. 같은 키의 재조회만 한다.
      if (entry.state !== "failed") throw new ObjectiveStoreError("followup_not_failed");
      return store.followupSettle(objectiveId, batchId, candidateId, { state: "abandoned" });
    },
    followupBatch(objectiveId, batchId) {
      try { return locate(objectiveId).stored.followupBatches?.find((batch) => batch.id === batchId) ?? null; }
      catch { return null; }
    },
    recorded(objectiveId) {
      const node = sessionRecord(objectiveId);
      return !!node && hasBoardRecord(load(node.commodoreId).get(objectiveId)) || commodoreIds().some((id) => !!load(id).get(objectiveId)?.pending);
    },

    ...createStandingDecisions(locate, dirFor, now),
    decisionUpdate(objectiveId, input) {
      const rawQuestion = input.question?.trim();
      const answer = input.answer.trim();
      const header = input.header?.trim();
      if ((rawQuestion !== undefined && (!rawQuestion || rawQuestion.length > MAX_DECISION_QUESTION)) || (!input.decisionId && !rawQuestion) || !answer || answer.length > MAX_DECISION_ANSWER || (input.why !== undefined && input.why.trim().length > MAX_COMMODORE_WHY) || (header !== undefined && !storedDecisionHeader.safeParse(header).success)) throw new ObjectiveStoreError("invalid_decision");
      let decision!: Decision;
      const objective = update(objectiveId, (stored) => {
        if (stored.removed) throw new ObjectiveStoreError("objective_removed");
        if (input.missionId && !stored.missions.some((mission) => mission.id === input.missionId)) throw new ObjectiveStoreError("unknown_mission");
        if (input.memberId && !(stored.members ?? []).some((member) => member.id === input.memberId)) throw new ObjectiveStoreError("unknown_member");
        const consultation = input.consultId ? (stored.consultations ?? []).find((entry) => entry.id === input.consultId) : undefined;
        if (input.consultId && !consultation) throw new ObjectiveStoreError("unknown_consultation");
        // 명시한 missionId가 우선이다. 없을 때만 상담에 연결된 임무가 아직 남아 있는 경우 이어받는다.
        const resolvedMissionId = input.missionId ?? (consultation?.missionId && stored.missions.some((mission) => mission.id === consultation.missionId) ? consultation.missionId : undefined);
        const by = { kind: "commodore" as const, commodoreId: input.by.commodoreId, ...(input.why?.trim() ? { why: input.why.trim() } : {}) };
        const decisions = stored.decisions ?? [];
        const at = now();
        if (input.decisionId) {
          const current = decisions.find((entry) => entry.id === input.decisionId);
          if (!current) throw new ObjectiveStoreError("unknown_decision");
          const question = rawQuestion ?? current.question.text;
          const { declined: _declined, ...rest } = current;
          decision = {
            ...rest, by, updatedAt: at,
            question: { ...(header ? { header } : current.question.header ? { header: current.question.header } : {}), text: question, options: current.question.options, multiSelect: current.question.multiSelect },
            answer: { selectedOptionIds: current.answer.selectedOptionIds, text: answer },
            ...(input.consultId ? { consultId: input.consultId } : {}),
            ...(resolvedMissionId ? { missionId: resolvedMissionId } : {}),
            ...(input.memberId ? { memberId: input.memberId } : {}),
          };
          return editedStored(action({ ...stored, decisions: decisions.map((entry) => entry.id === decision.id ? decision : entry) }, by, "decision", { targetId: decision.id }), ["decision"], by);
        }
        decision = {
          id: randomUUID(), by, at, updatedAt: at,
          question: { ...(header ? { header } : {}), text: rawQuestion!, options: [], multiSelect: false },
          answer: { selectedOptionIds: [], text: answer },
          ...(input.consultId ? { consultId: input.consultId } : {}),
          ...(resolvedMissionId ? { missionId: resolvedMissionId } : {}),
          ...(input.memberId ? { memberId: input.memberId } : {}),
        };
        return editedStored(action({ ...stored, decisions: [...decisions, decision] }, by, "decision", { targetId: decision.id }), ["decision"], by);
      });
      return { objective, decision };
    },

    consultAsk(objectiveId, input) {
      if (!input.question.trim() || input.question.length > MAX_CONSULTATION_TEXT) throw new ObjectiveStoreError("invalid_consultation");
      let consultation: StoredConsultation | null = null;
      const objective = update(objectiveId, (stored) => {
        if (stored.removed) throw new ObjectiveStoreError("objective_removed");
        if (input.missionId && !stored.missions.some((mission) => mission.id === input.missionId)) throw new ObjectiveStoreError("unknown_mission");
        consultation = {
          id: randomUUID(), question: input.question, at: now(), by: "commander",
          ...(input.missionId ? { missionId: input.missionId } : {}),
        };
        return { ...stored, consultations: [...(stored.consultations ?? []), consultation] };
      });
      return { objective, consultation: consultation! };
    },

    consultAnswer(objectiveId, input) {
      if (input.answer !== undefined && (!input.answer.trim() || input.answer.length > MAX_CONSULTATION_TEXT)) throw new ObjectiveStoreError("invalid_consultation");
      const located = locate(objectiveId);
      if (!located.recorded) throw new ObjectiveStoreError("unknown_objective");
      const current = (located.stored.consultations ?? []).find((entry) => entry.id === input.consultId);
      if (!current) throw new ObjectiveStoreError("unknown_consultation");
      if (current.reply) throw new ObjectiveStoreError("consultation_answered");
      const by: ObjectiveReviewer = typeof input.by === "object" && input.by.kind === "commodore"
        ? { kind: "commodore" as const, commodoreId: input.by.commodoreId }
        : input.by;
      const reply = input.answer === undefined
        ? { kind: "no-additional-advice" as const, at: now(), by }
        : { kind: "advice" as const, text: input.answer, at: now(), by };
      const consultation = { ...current, reply, delivery: { state: "pending" as const, at: now() } };
      const consultations = (located.stored.consultations ?? []).map((entry) => entry.id === consultation.id ? consultation : entry);
      const objective = commit(located.commodoreId, { ...located.stored, consultations });
      if (!objective) throw new ObjectiveStoreError("unknown_consultation");
      return { objective, consultation };
    },

    claimConsultationSend(objectiveId, consultId) {
      return transitionConsultation(objectiveId, consultId, "pending", "sending");
    },
    releaseConsultationSend(objectiveId, consultId) {
      transitionConsultation(objectiveId, consultId, "sending", "pending");
    },
    submitConsultationSend(objectiveId, consultId) {
      transitionConsultation(objectiveId, consultId, "sending", "submitted");
    },
    failConsultationSend(objectiveId, consultId) {
      transitionConsultation(objectiveId, consultId, "sending", "uncertain");
    },
    settleConsultationSends(objectiveId) {
      transitionConsultation(objectiveId, "*", "sending", "uncertain");
    },
  };

  /** 화면의 「완료」와 같은 조건을 서버가 원자적으로 다시 따진다 — 제안 대기·스티어링 우선·검토 대기. */
  function assertReviewable(stored: StoredObjective): void {
    if (stored.criteriaProposals?.length) throw new ObjectiveStoreError("criteria_pending");
    // 스티어링은 한 번이라도 깬 지휘관에게만 뜻이 있다 — 화면의 띠와 같은 정의(started && 편집 종류).
    const commander = sessionRecord(stored.id);
    const started = !!commander && readObjectiveLaunch(commander).started;
    if (started && stored.edited?.kinds.length) throw new ObjectiveStoreError("steer_required");
    if (!awaitingReview(stored)) throw new ObjectiveStoreError("not_in_review");
  }
  /** 후보의 출처 임무 — 이 목표에 있는 임무여야 한다. */
  function assertMission(stored: StoredObjective, missionId: string): void {
    if (!stored.missions.some((mission) => mission.id === missionId)) throw new ObjectiveStoreError("unknown_mission");
  }
  /** 근거 가운데 하나 이상은 관찰할 수 있어야 한다 — 줄 번호가 있는 파일 또는 명령. */
  function assertObservable(evidence: readonly FollowupEvidence[]): void {
    if (!evidence.some(observableEvidence)) throw new ObjectiveStoreError("evidence_not_observable");
  }
  /** 고른 open 후보를 화면이 본 rev 로 검증해 배치로 묶고 그 후보를 잠근다 — 완료와 함께 고르기와 채택만 하기가 같은 규칙을 쓴다. */
  function selectedBatch(stored: StoredObjective, selection: FollowupSelection, by: ObjectiveActor): Pick<StoredObjective, "followups" | "followupBatches"> {
    const batches = stored.followupBatches ?? [];
    const ids = selection.followups.map((entry) => entry.id);
    if (new Set(ids).size !== ids.length) throw new ObjectiveStoreError("followup_changed");
    const chosen = selection.followups.map((entry) => {
      const candidate = (stored.followups ?? []).find((existing) => existing.id === entry.id);
      if (!candidate || candidate.state !== "open" || candidate.rev !== entry.rev) throw new ObjectiveStoreError("followup_changed");
      return candidate;
    });
    if (batches.filter((batch) => !batch.items.every((entry) => followupSettled(entry.state))).length >= MAX_FOLLOWUP_BATCHES) throw new ObjectiveStoreError("followup_backlog");
    const items: StoredFollowupItem[] = chosen.map((candidate) => ({
      candidateId: candidate.id, rev: candidate.rev,
      snapshot: { title: candidate.title, summary: candidate.summary, userImpact: candidate.userImpact, fromMission: candidate.fromMission, brief: candidate.brief, evidence: [...candidate.evidence] },
      state: "creating", attempts: 0,
    }));
    const chosenIds = new Set(ids);
    return {
      followups: (stored.followups ?? []).map((candidate) => (chosenIds.has(candidate.id) ? { ...candidate, state: "selected" as const, batchId: selection.batchId } : candidate)),
      followupBatches: [...batches, { id: selection.batchId, at: now(), by, launch: selection.launch, items }],
    };
  }
  function openFollowup(stored: StoredObjective, candidateId: string): StoredFollowup {
    const target = (stored.followups ?? []).find((candidate) => candidate.id === candidateId);
    if (!target) throw new ObjectiveStoreError("unknown_followup");
    if (target.state !== "open") throw new ObjectiveStoreError("followup_locked");
    return target;
  }
  function batchItem(stored: StoredObjective, batchId: string, candidateId: string): { batch: StoredFollowupBatch; entry: StoredFollowupItem } {
    const batch = (stored.followupBatches ?? []).find((candidate) => candidate.id === batchId);
    const entry = batch?.items.find((candidate) => candidate.candidateId === candidateId);
    if (!batch || !entry) throw new ObjectiveStoreError("unknown_followup");
    return { batch, entry };
  }
  function replaceItem(stored: StoredObjective, batch: StoredFollowupBatch, updated: StoredFollowupItem): readonly StoredFollowupBatch[] {
    return (stored.followupBatches ?? []).map((candidate) => (candidate.id === batch.id ? { ...candidate, items: candidate.items.map((entry) => (entry.candidateId === updated.candidateId ? updated : entry)) } : candidate));
  }
  /** 배치가 상한을 넘으면 가장 오래된 끝난 배치를 누계로 접는다 — 건수는 잃지 않고, 진행 중 배치는 접지 않는다. */
  function foldBatches(stored: StoredObjective): StoredObjective {
    let batches = [...(stored.followupBatches ?? [])];
    let history: FollowupHistory | undefined = stored.followupHistory;
    while (batches.length > MAX_FOLLOWUP_BATCHES) {
      const index = batches.findIndex((batch) => batch.items.every((entry) => followupSettled(entry.state)));
      if (index < 0) break;
      const [old] = batches.splice(index, 1);
      const base = history ?? { batches: 0, created: 0, deleted: 0, abandoned: 0 };
      history = { batches: base.batches + 1, created: base.created + old!.items.filter((entry) => entry.state === "created").length, deleted: base.deleted + old!.items.filter((entry) => entry.state === "deleted").length, abandoned: base.abandoned + old!.items.filter((entry) => entry.state === "abandoned").length };
    }
    return batches.length === stored.followupBatches?.length ? stored : { ...stored, followupBatches: batches, ...(history ? { followupHistory: history } : {}) };
  }
  return store;
}
