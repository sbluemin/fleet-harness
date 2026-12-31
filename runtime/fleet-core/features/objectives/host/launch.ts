import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";

import type { ConsoleActionInput, ConsoleCoordinatesResult, ConsoleObjectiveObservation, ConsoleTurnEnd, ConsoleTurnFailure } from "@fleet-console/protocol/features/execution/shared/control";
import { toolReferencePrompt, toolReferenceTitle } from "../../execution/host/composer-tools.js";
import { MAX_COMPOSER_CONTEXT_REFERENCES, type ComposerContextReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { GroupWriteResult } from "@fleet-console/protocol/features/execution/shared/conversation/write-result";
import { splitPluginId } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import { readChatCommandLaneName } from "../../execution/host/agent/chat-events.js";
import { messageChannelKnown, readObjectiveLaunch, withObjectiveLaunchPreset } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ObjectivesFeatureDeps } from "./deps.js";

import { commanderRestFacts, livePersonHold, restClock } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { openUIFeedbackNote } from "@fleet-console/openui/feedback";
import { commanderFreshTurnNotice, commanderRestTurn, criteriaChangedTurn, humanWords, interruptedMemberMissionsNotice, memberFreshTurnNotice, memberMessageTurn, memberFailureTurn, memberUnreportedTurn, planTurn, promotedTurn, restartTurn, returnedTurn, startTurn, steerTurn, type PromptLanguage } from "./prompts.js";
import { OBJECTIVES_LAUNCH_SOURCE } from "../shared/records/launch-source.js";
import { consultationNotice, decisionUpdateNotice, decisionsChangedForConsult } from "../shared/consultations.js";
import { createModelCatalog } from "./catalog.js";
import { commanderRoutingPrompt, memberRoutingPrompt, ROUTING_ASSIGN_MAX_ITEMS, ROUTING_ASSIGN_MAX_PROMPT_SUM } from "./routing-prompt.js";
import { COMMANDER_TOOL_RENAMES, FLEET_COMMANDER_MCP_SERVER, FLEET_MEMBER_MCP_SERVER, FLEET_SWARM_COMMANDER_MCP_SERVER, MEMBER_TOOL_RENAMES, SWARM_COMMANDER_TOOL_RENAMES } from "./objective-tools.js";
import { checkedVoyageCriteria, lacksReportTool, newObjectiveMode, ObjectiveStoreError, type ObjectiveInit, type ObjectiveStore } from "./store.js";
import { describeQuietMission, expectsReport, memberFailureReason, objectiveUnderway, quietElapsed, quietSince, REPORT_QUIET_MS } from "@fleet-console/protocol/features/objectives/shared/signals";
import { COMMANDER_PRESET, MAX_CRITERIA, runsWithoutMissions, type VoyageCriteriaChange, type VoyageCriterionInput, heldNextOutcome, missionReady, notAppliedFailure, type MemberLaunch, type MemberNext, type MemberPatchInput, type MemberPreset, type ObjectiveModelSpeed, type ObjectiveActor, type Objective, type ObjectiveMember, type ObjectiveMessageDelivery, type ObjectiveMessageParty, type ObjectiveMemberUnreported, type PlanInput, type MissionAddInput, type MissionPatchInput } from "@fleet-console/protocol/features/objectives/shared/types";
import { deriveFailedOutcome } from "./views.js";

// Match the CLI's model-error result, not arbitrary assistant text or the quota state.
function transientModelFailure(failure: ConsoleTurnFailure | undefined): boolean {
  if (!failure || memberFailureReason(failure) === "limit_exhausted") return false;
  const details = [failure.error_details, failure.last_assistant_message].filter(Boolean).join("\n");
  const codes = [failure.error, failure.api_error];
  if (codes.some((code) => code !== undefined && /^(?:404|not_found(?:_error)?|model_not_found|authentication_failed|invalid_request(?:_error)?)$/i.test(code))
    || /API Error:\s*404\b|\bmodel[_ -]not[_ -]found\b|prompt is too long|context_length_exceeded|compaction failed/i.test(details)) return false;
  return codes.some((code) => code !== undefined && /^(?:server_error|overloaded(?:_error)?)$/i.test(code))
    || /(?:^|\n)\s*API Error:\s*(?:500|502|503|504|529)\b/i.test(details)
    || (memberFailureReason(failure) === "rate_limited" && /not your usage limit/i.test(details));
}

/**
 * 목표는 레코드로 태어난다. 첫 「개시」·「구상」에서만 같은 id 의 dormant 지휘관 Objective 을 세우고 깨운다.
 */

/** 전체 중단의 대상별 결과 — 건너뛴 이유와 실패를 숨기지 않는다. */
export interface StopTarget {
  readonly objectiveId: string;
  readonly outcome: "interrupted" | "skipped" | "failed";
  readonly reason?: string;
}

/** 전체 압축의 대상별 결과 — woken 은 보내기 전 휴면이었고 전달이 받아들여진 곳이다. */
export interface CompactTarget {
  readonly objectiveId: string;
  readonly outcome: "requested" | "rejected";
  readonly woken: boolean;
  readonly reason?: string;
}

export interface LaunchService {
  describe(): { readonly available: boolean };
  /** 목표 레코드만 만든다. 후속 후보는 안정적인 objectiveId 를 지정할 수 있다. */
  create(input: { readonly commodoreId: string; readonly cwd?: string; readonly theaterId: string; readonly theaterIdSpecified?: boolean; readonly title: string; readonly objectiveId?: string } & ObjectiveInit, options?: LaunchOptions): Promise<Objective>;
  /**
   * 고른 후속 후보와 함께 완료한다 — 완료·배치 기록을 한 번에 쓴 뒤 Core에 보관을 요청하고 후속 목표 레코드를
   * 뒤에서 만든다. 같은 배치로 다시 부르면 그대로 돌려준다.
   */
  completeWithFollowups(objectiveId: string, selection: { readonly batchId: string; readonly followups: readonly { readonly id: string; readonly rev: number }[] }, options?: LaunchOptions): Promise<Objective>;
  /** 고른 후속 후보만 후속 목표로 만든다 — 원본 목표를 완료하지 않으며 검토 대기와 완료 뒤 모두에서 쓴다. 같은 배치로 다시 부르면 그대로 돌려준다. */
  adoptFollowups(objectiveId: string, selection: { readonly batchId: string; readonly followups: readonly { readonly id: string; readonly rev: number }[] }, options?: LaunchOptions): Promise<Objective>;
  /** failed·confirming 배치 항목을 같은 스냅샷·같은 키로 다시 확인하거나 만든다. */
  retryFollowup(objectiveId: string, batchId: string, candidateId: string): Objective;
  /** 끝나지 않은 후속 생성(creating)을 이어 간다 — 기동 때와 원본이 복원될 때. objectiveId 가 없으면 모든 목표. */
  resumeFollowups(objectiveId?: string): void;
  /** 후속으로 만든 Objective 이 지워지거나 돌아왔다 — 그 후속을 배치에 가진 원본 화면을 다시 방송한다. */
  followupTargetChanged(sessionId: string): void;
  /** 다음 열기에서 이전 대화를 싣지 않는 새 세션으로 열도록 표시를 남긴다(실험 켜짐일 때만). */
  markNextOpenFresh(sessionId: string): void;
  /**
   * 기동 전 목표도 복원 가능하게 보관한다 — 지휘관 Objective 을 휴면 메타데이터로 세운 뒤 보관하므로(기동·모델 없음)
   * 보관함에서 복원하면 휴면 지휘관으로 돌아온다. 영구 삭제는 보관함의 purge만 맡는다.
   */
  archive(objectiveId: string): Promise<{ readonly objective: Objective; readonly deleted: boolean }>;
  /** 보관 사건이 그 목표의 판단 세션을 버린다. 세션이 없는 키는 호출만 하고 게이트웨이가 넘긴다. */
  releaseRoutingSession(objectiveId: string): Promise<void>;
  /** 옛 삭제 호출의 호환 경로 — 기동 여부와 무관하게 보관만 한다. */
  remove(objectiveId: string): Promise<Objective>;
  /** 옛 removed 레코드를 같은 ID의 dormant Objective 보관으로 이관한다. */
  migrateRemoved(): Promise<void>;
  restore(objectiveId: string): Promise<Objective>;
  /** 완료 기록과 Core 요청 의도를 저장한 뒤 지휘관 ID 하나로 보관을 요청한다. */
  complete(objectiveId: string, options?: LaunchOptions): Promise<Objective>;
  reopen(objectiveId: string, options?: LaunchOptions): Promise<Objective>;
  extend(objectiveId: string, context: string, options?: LaunchOptions & { direct?: boolean; readonly criteria?: readonly VoyageCriterionInput[] | undefined }): Promise<{ readonly objective: Objective; readonly objectiveId: string; readonly delivered?: boolean }>;
  /** Swarm을 기준이 있는 항해로 승격한다. 세션·구성원·도구 연결은 그대로이고 지휘관은 하던 일을 잇는다. */
  promote(objectiveId: string, options?: LaunchOptions & { readonly criteria?: readonly VoyageCriterionInput[] | undefined }): Promise<{ readonly objective: Objective; readonly objectiveId: string; readonly notice?: string; readonly delivered?: boolean }>;
  /** 모자란 기준의 봉인을 풀고 이유와 함께 지휘관을 다시 깨운다. */
  criteriaReturn(objectiveId: string, returns: readonly { readonly criterionId: string; readonly reason: string }[], options?: LaunchOptions): Promise<{ readonly objective: Objective; readonly delivered: boolean }>;
  /** 항해의 기준을 더하거나 고치거나 뺀다. 할 일이 남으면 지휘관에게 알린다. */
  criteriaChange(objectiveId: string, change: VoyageCriteriaChange, options?: LaunchOptions): Promise<{ readonly objective: Objective; readonly delivered: boolean }>;
  /**
   * Console 이 다시 선 뒤 진행 중이던 목표를 잇는다 — 지휘관에게 보드를 다시 읽고 이어 가라는 턴을 보낸다. 사람이 멈춘 목표, 구상·검토·
   * 결정·기준 대기는 건드리지 않는다. 잇지 못한 목표는 사령관이 알도록 남긴다(`takeResumeFailures`).
   */
  resumeInProgress(): Promise<void>;
  /** 이 사령관 몫의 재개 실패를 꺼낸다 — 한 번 꺼낸 것은 다시 주지 않는다. */
  takeResumeFailures(commodoreId: string): readonly { readonly objectiveId: string; readonly title: string; readonly error: string }[];
  /** 재개 실패가 새로 생기면 그 사령관 id 로 알린다. */
  subscribeResumeFailures(listener: (commodoreId: string) => void): () => void;
  /** 재시작 때 미완료 Core 요청만 재접수한다. 완료 상태만 보고 다시 보관하지 않는다. */
  resumeObjectiveIntents(): Promise<void>;
  rename(objectiveId: string, title: string): Promise<Objective>;
  /** 지휘관의 모델·강도 — 미기동·휴면·유휴면 곧바로, 턴이 도는 동안은 구성원과 같은 예약 경로로 다음 턴에 바꾼다. */
  setPreset(objectiveId: string, preset: { readonly model?: string; readonly effort?: string }): Promise<Objective>;
  /** 지휘관의 「이번 턴 뒤」 예약을 거둔다 — 세션은 실행값 그대로이고, 실패 표시도 같은 길로 닫는다. */
  commanderNextCancel(objectiveId: string): Promise<Objective>;
  /** 개시 — 구성원을 모은 뒤 지휘관에게 첫 알림을 보낸다. 띄우지 못한 구성원은 failed 로 알리고 개시는 이어 간다. */
  startCommander(objectiveId: string, options?: LaunchOptions): Promise<{ readonly objective: Objective; readonly objectiveId: string; readonly failed: readonly { readonly id: string; readonly role: string; readonly error: string }[]; readonly notice?: string }>;
  /** 「이번 턴 뒤」 예약을 거둔다 — 세션은 실행값 그대로이고 예약 전 선택으로 돌아간다. 실패 표시도 같은 길로 닫는다. */
  memberNextCancel(objectiveId: string, memberId: string): Promise<Objective>;
  /**
   * 기동 때 — 「다음 재개」 시절의 옛 예약은 적용으로 거두고(세션 좌표가 이미 그 값이다), 이번 턴 뒤를 기다리던 예약의 감시를 다시 건다.
   * objectiveId 를 주면 그 Objective(지휘관이든 구성원이든)의 목표만 — 삭제 유예·보관에서 돌아온 목표다. 감시자는 사라진 Objective 의
   * 예약을 놓으므로, 돌아온 뒤에는 여기서 다시 걸어야 옛 모델로 깨지 않는다.
   */
  resumeReservations(sessionId?: string): void;
  requestPlan(objectiveId: string, options?: LaunchOptions): Promise<{ readonly objective: Objective; readonly objectiveId: string; readonly notice?: string }>;
  missionPatched(objectiveId: string, missionId: string, patch: MissionPatchInput): Objective;
  /** 사람이 더한 임무(`by: "human"`)는 선행을 함께 주지 않았다면 미분류로 들어간다 — 지휘관의 추가는 지휘관이 이미 자리를 안다. */
  missionAdded(objectiveId: string, input: MissionAddInput, options?: { readonly by?: ObjectiveActor }): Objective;
  planApplied(objectiveId: string, plan: PlanInput): Objective;
  /**
   * 구성원 명단을 대기 기동하거나 휴면 세션째 재개한다. 호스트가 한 구성원의 기동·재개를 거절하면 그 구성원만 failed(코드와 함께)로
   * 알리고 나머지는 이어 간다. launch 가 없는 구성원은 한 번의 라우팅으로 모델을 받아 띄우고, 그 선택은 비워 둔다.
   */
  muster(objectiveId: string): Promise<readonly MusterMember[]>;
  /**
   * 사람이 화면에서 구성원을 수정한다.
   * 이미 띄운 구성원의 모델 선택은 곧바로(휴면·유휴) 또는 이번 턴 뒤(작업 중) 그 세션의 모델이 된다.
   */
  memberPatched(objectiveId: string, memberId: string, patch: MemberPatchInput): Promise<Objective>;
  /** 필요하면 부모를 휴면 복원한 뒤 자식 세션을 즉시 삭제하고 명단에서 뺀다. */
  memberRemoved(objectiveId: string, memberId: string): Promise<{ readonly objective: Objective; readonly missionIds: readonly string[] }>;
  /** 지휘관 Objective 이 지금 일하고 있는가(running·background) — 그동안 사람의 편집은 허용된 것만 받는다. */
  busy(objectiveId: string): boolean;
  notifyMemberAdded(objectiveId: string, memberId: string): Promise<"sent" | "deferred" | "failed">;
  /** 자문 회신 없이 남은 보드 결정을 지휘관에게 알린다. 세션이 없으면 false이고, 편집 표식은 다음 읽기가 말한다. */
  notifyDecisions(objectiveId: string): Promise<boolean>;
  /** 스티어링 — 지휘관에게 「바뀌었으니 보드를 다시 읽으라」는 한 줄을 보내고 쌓인 편집과 충족 판단을 비운다. */
  steer(objectiveId: string, options?: LaunchOptions): Promise<Objective>;
  /**
   * 사람의 말 — 지휘관이나 세션이 있는 구성원 하나에게 그대로 보낸다(작업 중이면 큐잉, 휴면이면 깨움, 허용 대기면 거절은 호스트가 정한다).
   * 구성원에게 갔으면 지휘관에게도 한 줄로 알린다 — 그 통지가 닿았는지는 notified 로 따로 말한다(구성원 전달은 이미 끝났다).
   */
  /** `attachmentIds` 는 사람이 입력창에서 올린 이미지 — 사람 입력(`actor: "human"`)일 때만 받는 세션 한 곳에 실린다. 지휘관 사본에는 싣지 않는다. */
  message(objectiveId: string, memberId: string | null, text: string, options?: MessageOptions, attachmentIds?: readonly string[]): Promise<{ readonly objective: Objective; readonly notified: boolean | null; readonly humanId?: string }>;
  /**
   * 지휘관·구성원 메시지. 기록을 먼저 남기고, 도는 턴이면 스티어링, 쉬면 새 턴, 잠들면 깨운 뒤 전달한다.
   * 재기동·권한 대기·PTY 없음이면 held 로 남기고 나중에 다시 넣는다. 버리지 않는다.
   */
  relay(fromSessionId: string, to: string, text: string, options?: { readonly replyTo?: string }): Promise<{ readonly messageId: string; readonly to: string; readonly delivery: ObjectiveMessageDelivery }>;
  /** 사람의 방송 — live 대상만 동시에 보내고, 휴면·미관측은 깨우지 않는다. */
  broadcast(objectiveId: string, text: string, options?: MessageOptions): Promise<GroupWriteResult>;
  /** 전체 중단 — 이미 있는 지휘관과 담당 Objective 에 인터럽트를 보낸다. */
  stop(objectiveId: string): Promise<{ readonly objective: Objective; readonly interrupted: number; readonly targets: readonly StopTarget[] }>;
  /** 전체 압축 — 지휘관과 objectiveId 가 있는 모든 구성원에게 "/compact" 를 보낸다. 큐잉·깨움·거절은 호스트 전달 경로가 정한다. */
  compact(objectiveId: string): Promise<{ readonly objective: Objective; readonly requested: number; readonly woken: number; readonly rejected: number; readonly excluded: number; readonly targets: readonly CompactTarget[] }>;
  /** Objective 이 삭제 유예에 들어갔다 — 지휘관이었다면 담당 Objective 도 함께 닫는다. */
  objectiveRecordDeleted(sessionId: string): void;
  /** Objective 이 복원 불가로 사라졌다 — 목표 레코드(지휘관)나 임무 연결(담당)을 거둔다. */
  objectiveRecordPurged(sessionId: string): void;
  /** 제목 등 Objective 쪽 값이 바뀌었다 — 목표 화면을 다시 방송한다. */
  objectiveRecordChanged(sessionId: string): void;
  /**
   * 완료되지 않은 목표의 live 지휘관·구성원만 관측 실패 전이를 감시한다.
   * 플러그인 서버는 활동 사건을 받지 않으므로, 예약 감시와 같이 그 집합만 약 1초마다 observe 를 다시 읽는다.
   * 대상이 없으면 타이머를 걸지 않는다.
   */
  watchLiveOutcomes(): void;
  /** 배정된 준비 임무가 무보고로 남아 있으면 지휘관에게 한 번 알린다. 대상이 없으면 타이머를 걸지 않는다. */
  watchReportQuiet(): void;
  /** 보드 판정의 관측 — 호스트 관측에 쉬기 시작한 시각(`restingSince`)을 얹는다. 정체를 세는 쪽(감독자·보드 도구)이 이 하나를 쓴다. */
  /** 자문 알림 — pending만 보내고, 접수 성공은 submitted다. 모델이 읽었다는 뜻이 아니다. */
  deliverConsultations(objectiveId: string): Promise<void>;
  observeBoard(sessionId: string): (ConsoleObjectiveObservation & { readonly restingSince?: number }) | null;
  /** 구성원이 일하는 동안 지휘관이 오래 쉬었으면 그 사실을 지휘관에게 한 번 보낸다. 그 정체가 아니거나 못 닿으면 false. */
  notifyCommanderRest(objectiveId: string): Promise<boolean>;
  dispose(): void;
}

export interface MusterMember {
  readonly id: string;
  readonly role: string;
  readonly session: string;
  readonly objectiveId: string;
  readonly state: "live" | "ready" | "launched" | "resumed" | "unknown" | "failed";
  readonly error?: string;
}

interface MessageOptions extends LaunchOptions {
  readonly clientSendId?: string;
  readonly contextReferences?: readonly ComposerContextReference[];
  readonly checkComputer?: () => Promise<boolean>;
}

export interface LaunchOptions {
  readonly actor?: ObjectiveActor;
  readonly language?: PromptLanguage;
  /** 사람이 개시·스티어링에 덧붙인 말 — 그 알림 아래 인용으로 가며, 스티어링의 비어 있지 않은 말은 지휘관 보드 공지에도 남긴다. 구상의 말은 목표의 `planRequest` 에 산다. */
  readonly context?: string;
  /** 세션이 아직 없는 목표의 첫 구상·개시에서만 쓴다. 세션이 있으면 적용하지 않는다. */
  readonly commander?: { readonly model?: string; readonly effort?: string };
  readonly signal?: AbortSignal;
}

const languageOf = (options?: LaunchOptions): PromptLanguage => (options?.language === "ko" ? "ko" : "en");
/** 사람 설정이 호출이 넘긴 모델보다 앞선다. plan·commence 가 이 문장을 그대로 돌려준다. */
export const PERSON_COMMANDER_NOTICE = "Supplied model/effort ignored; using person's Commander setting.";
/** 세션이 있는 목표에 plan·commence 가 모델이나 강도를 넘겼다. */
export const SESSION_COMMANDER_NOTICE = "Model/effort ignored: the Commander already has a session.";
/** 라우팅이 모델을 주지 못했다. 통신 실패와 409 가 같은 문장이다. */
const ROUTING_UNAVAILABLE_HINT = "Automatic model routing could not assign a model.";
const ROUTING_ASSIGN_PATH = "/api/v1/models/routing-assign";
const ROUTING_TIMEOUT_MS = 45_000;
/** 받는 세션의 답장 도구 — 받는 이가 지휘관이면 member_message, 구성원이면 message_commander. 광고명 단일 진실원천에서 찾고, 없으면 바로 실패한다. */
export function recipientReplyTool(server: string): string {
  const renames = server === FLEET_COMMANDER_MCP_SERVER ? COMMANDER_TOOL_RENAMES
    : server === FLEET_SWARM_COMMANDER_MCP_SERVER ? SWARM_COMMANDER_TOOL_RENAMES
      : server === FLEET_MEMBER_MCP_SERVER ? MEMBER_TOOL_RENAMES : null;
  const name = renames?.["message"];
  if (!name) throw new Error(`Objective reply tool missing: ${server}`);
  return name;
}
/** 지휘관 기본값 — Opus · high. 카탈로그가 다르면 깨울 때 호스트가 거절한다. */
/** 세션 이름 — 다른 세션이 이 세션을 부르는 주소. 담당 이름은 지휘관 이름의 머리를 잇는다. */
const commanderSession = () => `objective-${randomUUID().slice(0, 6)}-cmdr`;
/** 지휘관 이름이 없으면(따로 만든 Objective 이 지휘관) 목표 id 로 머리를 고정한다 — 한 목표의 구성원이 같은 머리를 잇는다. */
const memberSession = (objectiveId: string, commander: string | null, index: number) => `${commander ? commander.replace(/-cmdr$/, "") : `objective-${objectiveId.slice(0, 6)}`}-member-${index}`;

export interface LaunchServiceOptions {
  /** 사람이 그 사령관에 정한 지휘관 모델·강도. 첫 구상·개시가 호출이 넘긴 모델보다 이 설정을 먼저 쓴다. 없으면 null. */
  readonly commodoreCommander?: (commodoreId: string) => { readonly model: string; readonly effort?: string; readonly speed?: "standard" | "fast" | "ultrafast"; readonly fast?: boolean } | null;
  /** 그 사령관 세션의 모델·강도. 돌고 있으면 판단 모델이다. 세션이 없으면 null. */
  readonly commodoreSession?: (commodoreId: string) => { readonly model: string; readonly effort?: string } | null;
  /** 세션이 없을 때 쓰는 그 사령관의 해석된 모델·강도. 지휘관 모델로 돌아가지 않는다. */
  readonly commodoreCoordinates?: (commodoreId: string) => { readonly model: string; readonly effort?: string } | null;
  /** 무보고 깨움까지 기다리는 시간. 기본은 25분. 테스트가 짧은 값을 넣는다. */
  readonly reportQuietMs?: number;
  readonly now?: () => number;
}

export function createLaunchService(ctx: ObjectivesFeatureDeps, store: ObjectiveStore, serviceOptions: LaunchServiceOptions = {}): LaunchService {
  // 기동 정산만 sending을 uncertain으로 남긴다. 그 뒤의 일반 읽기는 진행 중인 시도를 재개하지 않는다.
  for (const current of store.all()) {
    if (!current.consultations.some((entry) => entry.delivery === "sending")) continue;
    try { store.settleConsultationSends(current.id); }
    catch { /* 소유 폴더가 없어도 기동 정산이 기능 시작을 막지 않는다. */ }
  }
  const modelCatalog = createModelCatalog(ctx);
  type RoutedSeat = { readonly model: string; readonly effort?: string };
  /** 판단 모델 — 도는 사령관 세션, 없으면 그 사령관의 해석된 좌표. 지휘관 모델은 쓰지 않는다. */
  const routingJudge = (commodoreId: string): { readonly model: string; readonly effort?: string } | null => {
    const running = serviceOptions.commodoreSession?.(commodoreId) ?? null;
    if (running?.model) return { model: running.model, ...(running.effort ? { effort: running.effort } : {}) };
    const resolved = serviceOptions.commodoreCoordinates?.(commodoreId) ?? null;
    if (resolved?.model) return { model: resolved.model, ...(resolved.effort ? { effort: resolved.effort } : {}) };
    return null;
  };
  const routingRequests = new Set<{ objectiveId: string; controller: AbortController }>();
  /** 목표 보관이 그 목표의 판단 세션을 버린다. 게이트웨이가 없어도 보관은 유지한다. */
  const discardRoutingSession = async (objectiveId: string): Promise<void> => {
    for (const request of routingRequests) if (request.objectiveId === objectiveId) request.controller.abort();
    const origin = ctx.server.origin();
    if (!origin) return;
    const timeout = AbortSignal.timeout(5_000);
    try {
      await fetch(`${origin}/api/v1/models/routing-session/dispose`, {
        method: "POST",
        headers: { ...ctx.server.selfHeaders(), "content-type": "application/json", origin, accept: "application/json" },
        body: JSON.stringify({ objectiveId }),
        redirect: "error",
        signal: timeout,
      });
    } catch { /* 세션이 없거나 게이트웨이가 닫혀도 보관은 남는다. */ }
  };
  /** routing-assign 한 번. 실패·409·모델 없는 항목은 맵에 없다. origin 이 없으면 null. 폴백 모델로 대신 채우지 않는다. */
  const postRouting = async (origin: string, objectiveId: string, judge: RoutedSeat, target: "commander" | "member", items: readonly { readonly key: string; readonly prompt: string }[], signal?: AbortSignal, commander?: { readonly model: string; readonly effort?: string }): Promise<Map<string, RoutedSeat> | null> => {
    const timeout = AbortSignal.timeout(ROUTING_TIMEOUT_MS);
    try {
      const response = await fetch(`${origin}${ROUTING_ASSIGN_PATH}`, {
        method: "POST",
        headers: { ...ctx.server.selfHeaders(), "content-type": "application/json", origin, accept: "application/json" },
        body: JSON.stringify({
          objectiveId, target,
          judge: { model: judge.model, ...(judge.effort ? { effort: judge.effort } : {}) },
          ...(commander ? { commander } : {}),
          items,
        }),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) return null;
      const body = await response.json() as { decisions?: unknown };
      if (!Array.isArray(body?.decisions)) return null;
      const known = new Set(items.map((item) => item.key));
      const seats = new Map<string, RoutedSeat>();
      for (const decision of body.decisions) {
        if (!decision || typeof decision !== "object") continue;
        const row = decision as { key?: unknown; model?: unknown; effort?: unknown };
        if (typeof row.key !== "string" || !known.has(row.key) || seats.has(row.key)) continue;
        if (typeof row.model !== "string" || row.model.length === 0) continue;
        seats.set(row.key, { model: canonicalModelId(row.model), ...(typeof row.effort === "string" && row.effort ? { effort: row.effort } : {}) });
      }
      return seats;
    } catch { return null; }
  };
  type RoutedSeats = (key: string) => RoutedSeat | undefined;
  const assignRouting = async (current: Objective, judge: RoutedSeat, target: "commander" | "member", items: readonly { readonly key: string; readonly prompt: string }[], signal?: AbortSignal, commander?: RoutedSeat): Promise<RoutedSeats | null> => {
    const origin = ctx.server.origin();
    if (!origin || !items.length) return null;
    const request = { objectiveId: current.id, controller: new AbortController() };
    const lifetime = signal ? AbortSignal.any([signal, request.controller.signal]) : request.controller.signal;
    // 응답을 기다리거나 앞선 구성원을 띄우는 동안 사령관이 바뀌면 이전 판단을 적용하지 않는다.
    const isCurrent = () => {
      if (disposed || lifetime.aborted) return false;
      const latest = routingJudge(current.commodoreId);
      return latest !== null && samePreset(latest, judge);
    };
    const decisions = new Map<string, RoutedSeat>();
    routingRequests.add(request);
    try {
      for (let start = 0; start < items.length; start += ROUTING_ASSIGN_MAX_ITEMS) {
        if (!isCurrent()) return null;
        const chunk = items.slice(start, start + ROUTING_ASSIGN_MAX_ITEMS);
        const seats = await postRouting(origin, current.id, judge, target, chunk, lifetime, commander);
        if (!seats) continue;
        for (const [key, seat] of seats) decisions.set(key, seat);
      }
      return (key) => isCurrent() ? decisions.get(key) : undefined;
    } finally {
      routingRequests.delete(request);
    }
  };
  const routingUnavailable = () => new ObjectiveStoreError("gateway_models_unavailable", undefined, { hint: ROUTING_UNAVAILABLE_HINT });
  const control = () => {
    const capability = ctx.consoleControl;
    if (!capability) throw new ObjectiveStoreError("launch_unavailable");
    return capability;
  };
  // 기동·재개·전달 뒤에 채운다. 그 전에 불리거나, 세션이 live 가 아니면 아무것도 하지 않는다.
  let touchLive: (sessionId: string) => void = () => {};
  // 실패 감시가 live 세션을 약 1초마다 읽으므로 휴식 시각도 그 간격으로 맞는다. 정체를 세는 쪽(감독자·보드 도구)과 같은 벽시계를 쓴다.
  const observeBoard = restClock((sessionId: string) => ctx.consoleControl?.observe(sessionId) ?? null);
  const objective = (objectiveId: string) => {
    const found = store.find(objectiveId);
    if (!found) throw new ObjectiveStoreError("unknown_objective");
    return found;
  };
  const referenceNode = (id: string) => ctx.objectiveRecords.describe ? ctx.objectiveRecords.describe(id)?.objectiveRecord ?? null : ctx.objectiveRecords.get(id);
  // 명시적인 편집·실행만 Core에 사용 의도를 전한다. metadata 조회·통지·삭제에는 쓰지 않는다.
  const accessObjective = async (id: string): Promise<void> => {
    if (ctx.objectiveRecords.access) await ctx.objectiveRecords.access(id, "ensure-active").catch(asStoreError);
    else if (!ctx.objectiveRecords.get(id)) throw new ObjectiveStoreError("unknown_objectiveRecord");
  };
  const editableObjective = (id: string): Objective => {
    const current = objective(id);
    if (current.done) throw new ObjectiveStoreError("objective_done");
    return current;
  };
  const patchObjective = (sessionId: string, patch: import("@fleet-console/protocol/features/objectives/shared/records/types").ObjectiveRecordPatchInput) => {
    if (!ctx.objectiveRecords.patch(sessionId, patch)) throw new ObjectiveStoreError("unknown_objective");
  };
  /**
   * 알림 문구의 언어를 그 Objective 에 남긴다. 지휘관은 `fleet-commander` 로,
   * 구성원은 `fleet-member` 로 일하고(지휘관은 읽고 쓰고, 구성원은 읽고 보고한다), Console 이 필요하면 사람이 그 Objective 에서 허용한다.
   */
  const rememberLanguage = (sessionId: string, language: PromptLanguage) => {
    const node = ctx.objectiveRecords.get(sessionId);
    if (node && node.objectiveLanguage !== language) ctx.objectiveRecords.patch(sessionId, { ...({ ...node, objectiveLanguage: language }) });
  };

  /**
   * 지휘관 턴 끝의 OpenUI 되먹임 — 그 턴의 최종 응답 원문에서 낸 모델용 메모를 목표별로 하나씩 둔다. 지휘관에게 가는 다음 입력 본문에
   * 한 번만 붙고 소비된다. 표시 문면(`display`)·보드·알림에는 싣지 않는다. 구성원은 OpenUI를 그리지 않으므로 모으지 않는다.
   */
  const pendingOpenUIFeedback = new Map<string, string>();
  const isSlashCommand = (text: string): boolean => text.trimStart().startsWith("/");
  const checkComputerReference = async (options?: MessageOptions) => {
    if (options?.contextReferences?.some((ref) => ref.kind === "tool" && ref.id === "computer")
      && !await options.checkComputer?.()) throw new ObjectiveStoreError("invalid_context_reference");
  };
  const resolveContextReferences = (
    commodoreId: string,
    rawRefs: readonly ComposerContextReference[] | undefined,
  ): readonly ComposerContextReference[] => {
    if (!rawRefs?.length) return [];
    if (rawRefs.length > MAX_COMPOSER_CONTEXT_REFERENCES) throw new ObjectiveStoreError("invalid_context_reference");
    const activePlugins = rawRefs.some((ref) => ref.kind === "plugin")
      ? new Map((ctx.objectivePlugins?.() ?? []).map((entry) => [entry.id, entry.label || splitPluginId(entry.id).plugin]))
      : null;
    const seen = new Set<string>();
    const resolved: ComposerContextReference[] = [];
    for (const ref of rawRefs) {
      const key = `${ref.kind}:${ref.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (ref.kind === "plugin") {
        const name = activePlugins?.get(ref.id);
        if (name === undefined) throw new ObjectiveStoreError("plugin_not_found");
        resolved.push({ kind: "plugin", id: ref.id, label: name.slice(0, 200) });
      } else {
        const label = toolReferenceTitle(ctx.composerTools, commodoreId, ref);
        if (label === null) throw new ObjectiveStoreError("invalid_context_reference");
        resolved.push({ ...ref, label });
      }
    }
    return resolved;
  };
  const applyContextReferences = (text: string, refs: readonly ComposerContextReference[]): string => {
    if (!refs.length) return text;
    const plugins = refs.filter((ref) => ref.kind === "plugin");
    const tools = refs.filter((ref) => ref.kind !== "plugin");
    const header = [
      ...(plugins.length ? ["Installed plugins referenced by the person:", ...plugins.map((ref) => `- ${JSON.stringify({ id: ref.id, name: ref.label })}`)] : []),
      ...(tools.length ? ["Fleet tools and tabs referenced by the person:", ...tools.map((ref) => `- ${toolReferencePrompt(ref)}`)] : []),
    ].join("\n");
    if (isSlashCommand(text)) {
      if (readChatCommandLaneName(text.trimStart()) !== null) return text;
      return `${text}\n\n${header}`;
    }
    return text ? `${header}\n\n${text}` : header;
  };
  const withCommanderFreshNotice = (sessionId: string, text: string): string => {
    if (isSlashCommand(text)) return text;
    if (ctx.consoleControl?.handlesOpeningNotice) return text;
    if (!ctx.consoleControl?.isNextOpenFresh?.(sessionId)) return text;
    if (text.startsWith(`목표 \`${sessionId}\`: Console 이 다시 시작돼`) || text.startsWith(`Objective \`${sessionId}\`: Console restarted`) || text.includes(`지휘관 새 세션`) || text.includes(`commander fresh session`)) {
      ctx.consoleControl?.consumeFreshNotice?.(sessionId);
      return text;
    }
    const lang = ctx.objectiveRecords.get(sessionId)?.objectiveLanguage === "ko" ? "ko" : "en";
    const current = store.find(sessionId);
    const mode = current?.executionMode;
    const memberNotice = current && !runsWithoutMissions(mode) ? interruptedMemberMissionsNotice(current, (id) => ctx.consoleControl?.isNextOpenFresh?.(id) ?? false, lang) : "";
    ctx.consoleControl?.consumeFreshNotice?.(sessionId);
    return `${commanderFreshTurnNotice(sessionId, lang, memberNotice, current?.members.length === 0, mode)}${text}`;
  };
  const withOpenUIFeedback = (sessionId: string, text: string): string => {
    if (isSlashCommand(text)) return text;
    const textWithFresh = withCommanderFreshNotice(sessionId, text);
    const note = pendingOpenUIFeedback.get(sessionId);
    if (note === undefined) return textWithFresh;
    pendingOpenUIFeedback.delete(sessionId);
    return `${textWithFresh}\n\n${note}`;
  };
  /**
   * 턴 전체 되먹임 넓히기 — 채팅 저널 꼬리에서 이번 턴의 assistant 텍스트 블록을 모아 다시 판정한다. 저널 `text`는
   * assistant 블록마다 하나씩(관측 꼬리처럼 끝에서 잘리지 않는다)이라 도구 호출 앞 블록도 든다. `turn-end` 표식으로
   * 이번 턴 범위를 잡고, 표식이 없으면 최종 원문 판정을 둔다. 텍스트가 없거나 그새 메모가 소비·교체됐으면 늦은 결과는 버린다.
   */
  const broadenOpenUIFeedback = async (objectiveId: string, fallback: string | null): Promise<void> => {
    try {
      const page = await ctx.consoleControl?.transcript?.(objectiveId, { limit: 200, tail: true });
      if (disposed || !page || "error" in page) return;
      const entries = page.entries;
      // 방금 끝난 턴의 표식은 onTurnEnd 전에 기록된다 — 마지막 표식이 이번 턴의 끝이고, 그 앞 표식(없으면 페이지 처음)부터가 이번 턴이다.
      // 페이지 안에 앞 표식이 없으면(첫 턴이거나 꼬리가 잘림) 페이지 전체가 이번 턴이다 — 앞 턴의 항목은 그 턴의 표식보다 앞에 있다.
      const isEnd = (entry: unknown) => (entry as { readonly kind?: unknown }).kind === "turn-end";
      const end = entries.findLastIndex(isEnd);
      if (end < 0) return;
      const start = entries.slice(0, end).findLastIndex(isEnd) + 1;
      const texts = entries.slice(start, end).flatMap((entry) => {
        const record = entry as { readonly kind?: unknown; readonly text?: unknown };
        return record.kind === "assistant" && typeof record.text === "string" && record.text.trim() ? [record.text] : [];
      });
      if (!texts.length) return;
      if ((pendingOpenUIFeedback.get(objectiveId) ?? null) !== fallback) return;
      const note = openUIFeedbackNote(texts.join("\n\n"));
      if (note === null) pendingOpenUIFeedback.delete(objectiveId);
      else pendingOpenUIFeedback.set(objectiveId, note);
    } catch { /* 최종 원문 판정을 둔다 */ }
  };
  // 오류를 보존해야 하는 통지는 이 경로를 직접 쓴다. 전송 상한도 호스트가 판단하며 원문은 그대로 둔다.
  // 지휘관에게 가는 입력은 이 한 곳(과 아래 직접 전송 몇 곳)에서 `withOpenUIFeedback` 으로 되먹임을 싣는다 — 종류별 프롬프트는 고치지 않는다.
  const requestSend = async (sessionId: string, text: string, display: string, origin?: Pick<ConsoleActionInput, "humanInput" | "clientSendId">, canDeliver?: () => boolean): Promise<void> => {
    if (!ctx.consoleControl) throw new ObjectiveStoreError("launch_unavailable");
    if (!ctx.objectiveRecords.get(sessionId)) throw new ObjectiveStoreError("unknown_objectiveRecord");
    await ctx.consoleControl.request({ kind: "send", objectiveId: sessionId, text: withOpenUIFeedback(sessionId, text), display, displayFormat: "markdown", ...origin }, canDeliver);
    touchLive(sessionId);
  };
  /**
   * 전달됐는지를 돌려준다 — 못 닿은 알림에 기대 상태를 지우면 다음 시작이 같은 변경을 말하지 못한다.
   * `display`는 채팅 원장에 설 사람의 말이다. 프롬프트는 모델의 것이라 원장에 서지 않는다.
   */
  const send = async (sessionId: string, text: string, display: string, reportFailure = false, humanInput?: ConsoleActionInput["humanInput"], clientSendId?: string): Promise<boolean> => {
    if (!ctx.consoleControl || !ctx.objectiveRecords.get(sessionId)) return false;
    const origin = humanInput ? { humanInput, ...(clientSendId ? { clientSendId } : {}) } : undefined;
    try { await requestSend(sessionId, text, display, origin); return true; }
    catch (error) {
      // 개시·구상은 사람이 재시도해야 할 실패다. 알림의 best-effort 전달과 달리 원인을 보존한다.
      if (reportFailure) asStoreError(error);
      return false;
    }
  };
  /**
   * 보드 행위(개시·구상·방향 수정)에 덧붙인 말의 출처 — 그룹 대화가 그 말을 쓴 쪽의 말풍선에 행위와 함께 세운다.
   * 사람이면 사람 입력, 사령관이면 사령관이 쓴 말이다. 덧붙인 말이 없거나 그 밖의 행위자면 없다: 그 지시는 플러그인 알림으로 선다.
   * 표시 문면은 프롬프트 속 인용(`humanWords`) 그대로라 세션을 다시 연 뒤에도 같은 구간이 선다.
   */
  const authoredWords = (context: string | undefined, act: NonNullable<ConsoleActionInput["humanInput"]>["act"], by: ObjectiveActor = "human"): ConsoleActionInput["humanInput"] => {
    if (!context?.trim()) return undefined;
    if (by === "human") return { id: randomUUID(), act };
    return typeof by === "object" && by.kind === "commodore" ? { id: randomUUID(), act, author: "commodore" } : undefined;
  };
  // 호스트 제어 경로의 거절(invalid_launch_option 등)은 코드 그대로 호출자에게 — 뭉개지 않는다.
  const asStoreError = (error: unknown): never => {
    if (error instanceof ObjectiveStoreError) throw error;
    const code = error instanceof Error ? error.message : "";
    throw new ObjectiveStoreError(/^[a-z_]{1,64}$/.test(code) ? code : "launch_failed");
  };
  const launch = async (input: { objectiveId: string; newObjectiveId?: string; commodoreId: string; cwd?: string; theaterId: string; title?: string; sessionName: string; model?: string; effort?: string; modelSpeed?: ObjectiveModelSpeed; dormant?: boolean; disableAutoMemory?: boolean; parentObjectiveId?: string; childSessionId?: string }): Promise<string> => {
    const result = await control().request({
      kind: "launch",
      commodoreId: input.commodoreId,
      theaterId: input.theaterId,
      ...(input.title ? { title: input.title } : {}),
      sessionName: input.sessionName,
      ...(input.dormant ? { dormant: true } : {}),
      // 명시한 켬·끔을 모두 보존한다. 생략은 옛 지휘관의 기존 설정이다.
      ...(input.disableAutoMemory !== undefined ? { disableAutoMemory: input.disableAutoMemory } : {}),
      ...(input.model && input.model !== "default" ? { model: input.model } : {}),
      ...(input.effort && input.effort !== "auto" ? { effort: input.effort } : {}),
      ...(input.modelSpeed && input.model === input.modelSpeed.model ? { modelSpeed: input.modelSpeed } : {}),
      // 구성원은 태어날 때부터 지휘관 아래 선다 — 코어가 목록 표면에서 빼고 지휘관이 대표한다.
      ...(input.parentObjectiveId && input.childSessionId ? { parentObjectiveId: input.parentObjectiveId, childSessionId: input.childSessionId } : {}),
      ...(input.newObjectiveId ? { newObjectiveId: input.newObjectiveId } : {}),
    });
    touchLive(result.objectiveId);
    // 이 빌드가 세운 세션은 message 도구를 이미 안다. 이주 문장은 예전 빌드가 띄운 세션에만 한 번 붙인다.
    store.markChannelTold(input.objectiveId, result.objectiveId);
    return result.objectiveId;
  };

  // 답을 기다리는 지휘관 도구 호출 — 목표·요청마다 하나. 답이 오면 프롬프트 대신 이 호출이 답을 받는다.

  // 같은 목표에 기동 요청이 겹치면 Objective 이 둘 뜬다 — 기동이 끝날 때까지 자리를 잡아 둔다.
  const pending = new Set<string>();
  /** 메시지 하나를 전하려고 구성원 하나만 세우는 중인 목표. 나머지 세션은 정해져 있어 다른 일을 막지 않는다. */
  const deliveryMusters = new Set<string>();
  /** 개시처럼 어느 세션이 설지 아직 정해지지 않은 소집이 도는가. */
  const mustering = (id: string): boolean => pending.has(`${id}:muster`) && !deliveryMusters.has(id);
  const commanderClaims = new Map<string, { readonly mode: "start" | "plan"; readonly task: Promise<unknown> }>();
  const claim = async <T,>(key: string, run: () => Promise<T>, mode?: "start" | "plan"): Promise<T> => {
    const existing = commanderClaims.get(key);
    if (existing) {
      if (existing.mode !== mode) throw new ObjectiveStoreError("slot_taken");
      return existing.task as Promise<T>;
    }
    if (pending.has(key)) throw new ObjectiveStoreError("slot_taken");
    pending.add(key);
    const task = run();
    if (mode) commanderClaims.set(key, { mode, task });
    try { return await task; } finally { pending.delete(key); commanderClaims.delete(key); }
  };

  // 최초 기동은 목표의 UUID 에 묶는다. 실패 후 재시도는 기존 Objective 을 되찾는다.
  // choice 가 없으면(구성원 전달이 세션 없는 지휘관을 깨울 때) 같은 순서로 고른다. 호출자가 사령관이 아니면 보드 기본이다.
  const ensureCommander = async (objectiveId: string, choice?: { readonly model: string; readonly effort?: string; readonly modelSpeed?: ObjectiveModelSpeed }): Promise<void> => {
    // 에이전트가 지운 목표는 사람이 되돌리기 전에는 기동하지 않는다.
    if (store.find(objectiveId)?.removed) throw new ObjectiveStoreError("objective_removed");
    const pendingCommander = store.pending(objectiveId);
    const existing = referenceNode(objectiveId);
    // 이미 세션이 있으면 새로 띄우지 않는다. 다시구상·확장·재개·재시작이 이 길이다.
    if (existing) {
      await accessObjective(objectiveId);
      if (pendingCommander) {
        if (existing.commodoreId !== pendingCommander.commodoreId || readObjectiveLaunch(existing).sessionName !== pendingCommander.sessionName) throw new ObjectiveStoreError("objectiveRecord_id_taken");
        store.launched(objectiveId);
      }
      return;
    }
    if (!pendingCommander) throw new ObjectiveStoreError("unknown_objectiveRecord");
    const preset = choice ?? (await resolveFirstCommander(objectiveId)).choice;
    // 저장된 모델은 읽지 않는다. 지금 고른 값만 기동 요청에 싣고, 거절되면 세션은 생기지 않는다.
    const { model: _ignoredModel, effort: _ignoredEffort, modelSpeed: _ignoredSpeed, ...rest } = pendingCommander;
    // 지휘관은 늘 채팅으로 선다 — 구성원 채팅 입력창이 보드 동작을 받는다. 옛 터미널 프리셋이 저장된 목표도 채팅으로 띄운다.
    const launchedId = await launch({
      ...rest, model: preset.model, ...(preset.effort ? { effort: preset.effort } : {}), ...(preset.modelSpeed ? { modelSpeed: preset.modelSpeed } : {}),
      objectiveId, dormant: true, newObjectiveId: objectiveId,
    }).catch(asStoreError);
    if (launchedId !== objectiveId) throw new ObjectiveStoreError("objectiveRecord_id_taken");
    if (store.pending(objectiveId)) store.launched(objectiveId);
  };

  /** 지금 기동에 쓸 지휘관 모델 — 아직 안 떴으면 pending, 아니면 세션 좌표. */
  const commanderPresetOf = (objectiveId: string): { readonly model?: string; readonly effort?: string } => {
    const pendingCommander = store.pending(objectiveId);
    const node = pendingCommander ? null : referenceNode(objectiveId);
    const source = pendingCommander ?? (node ? readObjectiveLaunch(node) : store.find(objectiveId)?.commander);
    if (!source?.model) return {};
    return { model: source.model, ...(source.effort ? { effort: source.effort } : {}) };
  };
  /**
   * 구상·개시 직전에 이미 있는 지휘관 모델이 아직 켜져 있는지 확인한다. 사람이 사령관 설정에 명시한 모델은 생성 때와 같이
   * 실행 카탈로그 가용성만 본다. 그 밖의 모델은 enabled-models 에 없으면 거절하고, 최신 목록을 실어 고르게 한다.
   * critical 이라는 이유만으로 거절하지 않는다. 목록을 읽지 못하면 추측으로 통과시키지 않는다.
   */
  const assertCommanderCandidate = async (objectiveId: string, edit: string): Promise<void> => {
    const choice = commanderPresetOf(objectiveId);
    if (!choice.model) return;
    const current = store.find(objectiveId);
    const configured = current ? serviceOptions.commodoreCommander?.(current.commodoreId) ?? null : null;
    if (configured && canonicalModelId(configured.model) === canonicalModelId(choice.model)) {
      await modelCatalog.checkAvailable({ model: choice.model }, undefined);
      return;
    }
    try {
      await modelCatalog.checkProposal({ model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) }, undefined);
    } catch (error) {
      if (error instanceof ObjectiveStoreError && error.code === "model_not_in_gateway_models") {
        throw new ObjectiveStoreError(error.code, undefined, { ...error.details, hint: `${edit} to set commanderModel to one of the supplied models, and commanderEffort if needed; retry.` });
      }
      throw error;
    }
  };
  /**
   * 세션이 아직 없는 목표의 첫 구상·개시에서 모델을 고른다. 사람 설정, 호출이 넘긴 모델, 사령관이면 라우팅, 그 밖은 보드 기본.
   * 강도만 넘기면 거절한다. 라우팅이 모델을 주지 못하면 세션을 만들지 않는다.
   */
  const resolveFirstCommander = async (objectiveId: string, options?: LaunchOptions): Promise<{ readonly choice: { readonly model: string; readonly effort?: string; readonly modelSpeed?: ObjectiveModelSpeed }; readonly notice?: string }> => {
    const current = objective(objectiveId);
    const suppliedModel = options?.commander?.model;
    const suppliedEffort = options?.commander?.effort;
    const supplied = suppliedModel !== undefined || suppliedEffort !== undefined;
    const configured = serviceOptions.commodoreCommander?.(current.commodoreId) ?? null;
    if (configured) {
      await modelCatalog.checkAvailable({ model: configured.model }, options?.signal);
      const configuredSpeed = configured.speed ?? (configured.fast === true ? "fast" as const : configured.fast === false ? "standard" as const : undefined);
      return {
        choice: {
          model: configured.model,
          ...(configured.effort ? { effort: configured.effort } : {}),
          ...(configuredSpeed ? { modelSpeed: { model: configured.model, speed: configuredSpeed } } : {}),
        },
        ...(supplied ? { notice: PERSON_COMMANDER_NOTICE } : {}),
      };
    }
    if (suppliedModel !== undefined) {
      const checked = await modelCatalog.checkCommander({ model: suppliedModel, ...(suppliedEffort !== undefined ? { effort: suppliedEffort } : {}) }, options?.signal);
      return { choice: { model: checked.model, ...(checked.effort ? { effort: checked.effort } : {}) } };
    }
    if (suppliedEffort !== undefined) throw new ObjectiveStoreError("invalid_arguments");
    if (typeof options?.actor === "object" && options.actor.kind === "commodore") {
      const judge = routingJudge(current.commodoreId);
      if (!judge) throw routingUnavailable();
      const decided = await assignRouting(current, judge, "commander", [{ key: objectiveId, prompt: commanderRoutingPrompt(current) }], options.signal);
      const seat = decided?.(objectiveId);
      if (!seat) throw routingUnavailable();
      return { choice: seat };
    }
    return { choice: { model: COMMANDER_PRESET.model, effort: COMMANDER_PRESET.effort } };
  };
  /**
   * 보관이 세션 레코드만 만든 목표 — 첫 턴이 없고 모델도 없다. 구상·개시가 pending 과 같은 순서로 모델을 정한 뒤 깨운다.
   * 모델이 이미 있으면 그대로 두고, 바꾸는 길은 edit 이다. `started` 는 세션에 첫 턴이 잡혔는가(`readObjectiveLaunch`)다.
   */
  const unstartedWithoutModel = (node: Record<string, unknown>): boolean => {
    const info = readObjectiveLaunch(node);
    return !info.started && !info.model;
  };
  /** 이미 있는 미시작 레코드에 고른 모델을 쓴다. 거절은 이 함수 앞에서 나므로 모델 없는 깨움은 없다. */
  const writeUnstartedModel = async (objectiveId: string, choice: { readonly model: string; readonly effort?: string; readonly modelSpeed?: ObjectiveModelSpeed }): Promise<void> => {
    await accessObjective(objectiveId);
    const active = ctx.objectiveRecords.get(objectiveId);
    if (!active) throw new ObjectiveStoreError("unknown_objective");
    // 수정 전 컴패니언·모바일이 출처나 세션 없이 남긴 미시작 레코드는 첫 구상·개시에서 출처를 채운다.
    // 다른 소유자의 launchedBy나 이미 시작된 일반 채팅 세션은 건드리지 않는다.
    if (active.launchedBy === undefined && !readObjectiveLaunch(active).started) {
      patchObjective(objectiveId, {
        launchedBy: OBJECTIVES_LAUNCH_SOURCE,
        ...(active.session === undefined ? { session: { harness: "claude-code" } } : {}),
      });
    }
    const currentActive = ctx.objectiveRecords.get(objectiveId) ?? active;
    const apply = ctx.consoleControl?.setUnstartedPreset;
    if (apply) {
      const result = await apply(objectiveId, { model: choice.model, effort: choice.effort ?? null });
      if (!result.ok) throw coordinatesError(result);
    } else patchObjective(objectiveId, withObjectiveLaunchPreset(currentActive, { model: choice.model, ...(choice.effort ? { effort: choice.effort } : {}) }));
    if (choice.modelSpeed) {
      const node = ctx.objectiveRecords.get(objectiveId);
      if (!node) throw new ObjectiveStoreError("unknown_objective");
      const session = node.session && typeof node.session === "object" && !Array.isArray(node.session) ? node.session as Record<string, unknown> : {};
      patchObjective(objectiveId, { session: { ...session, modelSpeed: choice.modelSpeed } });
    }
    store.refresh(objectiveId);
  };
  /** 세션이 있고 모델이 있으면 넘긴 값은 적용하지 않고 후보만 다시 확인한다. 없거나 미시작·무모델이면 고른 모델로 기동한다. */
  const openCommander = async (objectiveId: string, options?: LaunchOptions): Promise<string | undefined> => {
    const supplied = options?.commander?.model !== undefined || options?.commander?.effort !== undefined;
    const node = referenceNode(objectiveId);
    if (node && !unstartedWithoutModel(node)) {
      const commodore = typeof options?.actor === "object" && options.actor.kind === "commodore";
      await assertCommanderCandidate(objectiveId, commodore ? "Use objective_manage with action edit" : "Edit the Commander settings");
      await ensureCommander(objectiveId);
      return supplied ? `${SESSION_COMMANDER_NOTICE} ${commodore ? "Use objective_manage with action edit." : "Change them through edit."}` : undefined;
    }
    const decided = await resolveFirstCommander(objectiveId, options);
    if (node) await writeUnstartedModel(objectiveId, decided.choice);
    await ensureCommander(objectiveId, node ? undefined : decided.choice);
    return decided.notice;
  };

  /** 재시작 뒤 잇지 못한 목표 — 사령관이 꺼내 갈 때까지 메모리에만 둔다. */
  const resumeFailures = new Map<string, { readonly commodoreId: string; readonly title: string; readonly error: string }>();
  const resumeFailureListeners = new Set<(commodoreId: string) => void>();
  /** 스스로 잇지 못한 목표 — 사령관이 꺼내 가도록 남기고 듣는 쪽에 알린다. */
  const resumeFailed = (current: Objective, error: unknown) => {
    const code = error instanceof ObjectiveStoreError ? error.code : error instanceof Error && /^[a-z_]{1,64}$/.test(error.message) ? error.message : "resume_failed";
    resumeFailures.set(current.id, { commodoreId: current.commodoreId, title: current.title, error: code });
    console.warn(`[objectives] Objective did not continue on its own: ${code}`);
    for (const listener of resumeFailureListeners) { try { listener(current.commodoreId); } catch { /* 듣는 쪽의 오류는 재개와 무관하다. */ } }
  };
  const stopping = new Set<string>();
  /** 재시작과 턴 회복 모두 사람의 중지·승인 결정을 앞서지 않는다. */
  const canAutoContinue = (current: Objective): boolean => !disposed && objectiveUnderway(current) && !current.archived
    && current.stoppedAt === null && !stopping.has(current.id) && !current.awaitingReview && !current.criteriaProposals.length
    && !current.personHolds.some((hold) => livePersonHold(current, hold.target));
  const resumable = (current: Objective): boolean => canAutoContinue(current)
    && (runsWithoutMissions(current.executionMode) || current.missions.some((mission) => !mission.done) || current.awaitingHandoff);
  const canRestart = (objectiveId: string): boolean => {
    const current = store.find(objectiveId);
    const observed = ctx.consoleControl?.observe(objectiveId);
    // 복원된 채팅에는 이번 Console 에서 열린 턴이 없다. 새 턴(예약 포함)이 이미 이었다면 재시작 통지도 넣지 않는다.
    return !!current && resumable(current) && !ctx.objectiveRecords.isTransitioning?.(objectiveId)
      && (!observed || observed.activity === "idle" && observed.attention?.kind !== "input" && observed.attention?.kind !== "permission"
        && (!observed.output || observed.output.outcome === "unknown"));
  };
  /** 개시가 세울 구성원 — 임무를 하나라도 맡은 구성원만. 나머지는 첫 메시지에서 세운다. */
  const assignedMembers = (current: Objective): ReadonlySet<string> => new Set(current.missions.flatMap((mission) => mission.member ? [mission.member] : []));
  /** 세션 좌표의 모델·강도를 그대로 이 값으로 — 강도가 없으면 그 모델의 기본으로 뜨도록 지운다. */
  const withSessionPreset = (payload: Record<string, unknown>, preset: MemberPreset): Record<string, unknown> => {
    const next = withObjectiveLaunchPreset(payload, preset);
    const session = { ...(next.session as Record<string, unknown>) };
    if (!preset.model) delete session.model;
    if (!preset.effort) delete session.effort;
    return { ...next, session };
  };
  const samePreset = (a: MemberPreset, b: MemberPreset) => canonicalModelId(a.model ?? "") === canonicalModelId(b.model ?? "") && (a.effort ?? "") === (b.effort ?? "");
  const sameLaunch = (a: MemberLaunch | null | undefined, b: MemberLaunch | null | undefined) => {
    if (!a || !b) return !a && !b;
    return samePreset(a, b);
  };
  const presetOf = (value: MemberPreset): MemberPreset => ({ ...(value.model ? { model: value.model } : {}), ...(value.effort ? { effort: value.effort } : {}) });
  /** 호스트의 거절 코드 — 형식에 맞지 않으면 launch_failed. */
  const failureCode = (error: unknown): string => { const code = error instanceof Error ? error.message : ""; return /^[a-z_]{1,64}$/.test(code) ? code : "launch_failed"; };
  const WORKING = new Set(["running", "background"]);
  const working = (sessionId: string): boolean => {
    const observation = ctx.consoleControl?.observe(sessionId);
    return !!observation && observation.lifecycle !== "dormant" && WORKING.has(observation.activity);
  };
  const stoppable = (sessionId: string) => { const observation = ctx.consoleControl?.observe(sessionId); return !!observation && observation.lifecycle !== "dormant" && observation.activity !== "idle" && observation.activity !== "ended"; };
  // 완료·완료 해제의 순서만 지킨다. Cluster 구성·정지·복원은 Core가 소유한다.
  const objectiveRecordRequests = new Map<string, Promise<unknown>>();
  let removalMigrationTimer: ReturnType<typeof setTimeout> | null = null;
  const orderedObjectiveRequest = async <T,>(id: string, run: () => Promise<T>): Promise<T> => {
    const task = (objectiveRecordRequests.get(id) ?? Promise.resolve()).catch(() => undefined).then(run);
    objectiveRecordRequests.set(id, task);
    try { return await task; } finally { if (objectiveRecordRequests.get(id) === task) objectiveRecordRequests.delete(id); }
  };
  const migrateRemoval = async (id: string): Promise<void> => {
    const current = objective(id);
    // 옛 정리(removed) 데이터만 이관한다. 완료는 보관하지 않으므로 기동 전 완료 목표도 사람이 따로 보관하기 전까지 그대로 둔다.
    if (!current.removed) return;
    await archiveCommanderRecord(id);
    store.migratedRemoval(id);
    store.refresh(id);
  };
  /**
   * 목표의 지휘관 Objective 을 보관한다 — 아직 없으면(기동 전) 같은 ID·세션 이름의 휴면 메타데이터로 먼저 세운다. 모델·자격증명·Agent 기동에
   * 의존하지 않는다. 레코드 쪽(pending·removed) 정리는 부르는 쪽이 보관이 확정된 뒤에 한다.
   */
  const archiveCommanderRecord = async (id: string): Promise<void> => {
    const current = objective(id);
    if (!ctx.objectiveRecords.archive) throw new ObjectiveStoreError("objectiveRecord_lifecycle_unavailable");
    const config = store.pending(id);
    let existing = referenceNode(id);
    if (existing && config) {
      if (existing.commodoreId !== current.commodoreId || readObjectiveLaunch(existing).sessionName !== config.sessionName) throw new ObjectiveStoreError("objectiveRecord_id_taken");
    }
    if (!existing) {
      if (!config) throw new ObjectiveStoreError("unknown_objectiveRecord");
      // 이관·보관은 모델·자격증명·Agent 기동에 의존하지 않는다. 공개 Objective 저장 포트로 휴면 메타데이터만 만든다.
      try {
        const created = ctx.objectiveRecords.create({ id, commodoreId: config.commodoreId, cwd: config.cwd, theaterId: config.theaterId,
          title: config.title, createdAt: config.createdAt,
          ...({ launchedBy: OBJECTIVES_LAUNCH_SOURCE, dormantBorn: true, restoredDormant: true,
            session: { harness: "claude-code", source: "launch", sessionName: config.sessionName,
              disableAutoMemory: true,
              ...(config.model ? { model: config.model } : {}), ...(config.effort ? { effort: config.effort } : {}),
              ...(config.modelSpeed ? { modelSpeed: config.modelSpeed } : {}) } }) });
        if (created.id !== id) throw new ObjectiveStoreError("objectiveRecord_id_taken");
      } catch (error) { asStoreError(error); }
      existing = referenceNode(id);
      if (!existing || existing.commodoreId !== current.commodoreId) throw new ObjectiveStoreError("objectiveRecord_id_taken");
    }
    // removed/pending와 첨부는 보관 확정 전 건드리지 않는다. 응답을 잃어도 같은 ID·Theater·세션 이름으로 재시도한다.
    await ctx.objectiveRecords.archive(id).catch(asStoreError);
  };
  /** 기동·소집 중인 목표의 완료 상태 변경을 거절한다. 메시지 전달이 구성원을 세우는 중이면 막지 않는다. 그 전달이 보내기 직전에 다시 확인한다. */
  const assertIdle = (id: string) => {
    if (pending.has(id) || mustering(id)) throw new ObjectiveStoreError("objective_busy");
  };
  /** 완료 해제·확장 전 지휘관 Objective 을 활성 위치로 되돌리는 요청. 완료는 보관하지 않으므로 의도를 남기지 않는다. */
  const lifecycleIntent = (id: string) => {
    assertIdle(id);
    if (store.pending(id)) return undefined;
    if (!ctx.objectiveRecords.access) throw new ObjectiveStoreError("objectiveRecord_lifecycle_unavailable");
    return { requestId: randomUUID(), action: "ensure-active" as const };
  };
  const applyObjectiveIntent = async (id: string): Promise<void> => {
    const intent = store.lifecycleIntent(id);
    if (!intent) return;
    try {
      // "archive"는 완료가 보관하던 옛 버전이 남긴 요청이다. 보관은 사람이 따로 하므로 적용하지 않고 승인만 한다.
      if (intent.action !== "archive") {
        if (!ctx.objectiveRecords.access) throw new ObjectiveStoreError("objectiveRecord_lifecycle_unavailable");
        await ctx.objectiveRecords.access(id, "ensure-active");
      }
      store.acknowledgeObjectiveIntent(id, intent.requestId);
    } catch (error) { asStoreError(error); }
  };
  /** 지휘관이 한 번도 깨지 않았다 — 보드를 처음부터 읽으므로 앞서 쌓인 편집 기록은 뜻이 없다. */
  const neverStarted = (sessionId: string) => { const node = ctx.objectiveRecords.get(sessionId); return !!node && !readObjectiveLaunch(node).started; };
  /**
   * 첫 깨움의 「깨었음」은 CLI 가 뜬 뒤 세션 좌표가 Objective 에 적힐 때(capture hook) 비동기로 켜진다. 목표 레코드는 그대로라
   * 화면에 방송이 나가지 않는다 — 그러면 화면은 개시 전 문구를 계속 보이고 사람은 개시를 다시 누르게 된다. 좌표가 적히는 대로
   * 목표를 한 번 다시 방송한다. 응답을 붙잡지 않도록 뒤에서 돌고(띠의 「보내는 중…」은 응답까지만 선다), 상한을 넘기거나
   * 지휘관이 사라지면 그만둔다.
   */
  const announceTimers = new Set<ReturnType<typeof setTimeout>>();
  const ANNOUNCE_POLL_MS = 250;
  const ANNOUNCE_DEADLINE_MS = 60_000;
  const announceStarted = (objectiveId: string) => {
    const deadline = Date.now() + ANNOUNCE_DEADLINE_MS;
    const tick = () => {
      if (!ctx.objectiveRecords.get(objectiveId)) return;
      if (!neverStarted(objectiveId)) { store.refresh(objectiveId); return; }
      if (Date.now() >= deadline) return;
      const timer = setTimeout(() => { announceTimers.delete(timer); tick(); }, ANNOUNCE_POLL_MS);
      announceTimers.add(timer);
    };
    tick();
  };
  /** `proceed`를 주면 메시지 하나를 전하려는 소집이다. 세우는 사이 목표가 멈추거나 끝나면 거짓이 되고, 그 구성원은 더 열지 않는다. */
  const muster = (objectiveId: string, scope?: (current: Objective) => ReadonlySet<string>, proceed?: () => boolean): ReturnType<LaunchService["muster"]> => claim(`${objectiveId}:muster`, async () => {
    if (!proceed) return musterClaimed(objectiveId, scope);
    deliveryMusters.add(objectiveId);
    try { return await musterClaimed(objectiveId, scope, proceed); } finally { deliveryMusters.delete(objectiveId); }
  });
  const musterClaimed = async (objectiveId: string, scope?: (current: Objective) => ReadonlySet<string>, proceed?: () => boolean): ReturnType<LaunchService["muster"]> => {
    const superseded = () => !!proceed && !proceed();
    let current = objective(objectiveId);
    if (current.planning) throw new ObjectiveStoreError("planning_only");
    if (current.criteriaProposals.length) throw new ObjectiveStoreError("criteria_pending");
    if (current.done) throw new ObjectiveStoreError("objective_done");
    await accessObjective(objectiveId);
    current = editableObjective(objectiveId);
    const only = scope?.(current);
    const needsRoute = current.members.filter((member) => {
      if (only && !only.has(member.id)) return false;
      if (member.launch) return false;
      return !referenceNode(member.id) && !ctx.objectiveRecords.get(member.id);
    });
    let routed: RoutedSeats | null = null;
    if (needsRoute.length > 0) {
      const judge = routingJudge(current.commodoreId);
      const stored = commanderPresetOf(objectiveId);
      const commander = stored.model ? { model: stored.model, ...(stored.effort ? { effort: stored.effort } : {}) } : undefined;
      const items: { key: string; prompt: string }[] = [];
      if (judge) {
        for (let start = 0; start < needsRoute.length; start += ROUTING_ASSIGN_MAX_ITEMS) {
          const chunk = needsRoute.slice(start, start + ROUTING_ASSIGN_MAX_ITEMS);
          const max = Math.floor(ROUTING_ASSIGN_MAX_PROMPT_SUM / chunk.length);
          for (const member of chunk) items.push({ key: member.id, prompt: memberRoutingPrompt(current, member, max) });
        }
        routed = await assignRouting(current, judge, "member", items, undefined, commander);
      }
    }
    const members: MusterMember[] = [];
    for (let index = 0; index < current.members.length; index += 1) {
      const member = current.members[index]!;
      if (only && !only.has(member.id)) continue;
      const sessionId = member.id;
      const reference = sessionId ? referenceNode(sessionId) : null;
      if (reference && reference.commodoreId !== current.commodoreId) throw new ObjectiveStoreError("unknown_objectiveRecord");
      if (sessionId && reference) await accessObjective(sessionId);
      const observation = sessionId ? ctx.consoleControl?.observe(sessionId) : null;
      const node = sessionId ? ctx.objectiveRecords.get(sessionId) : null;
      if (node && node.commodoreId !== current.commodoreId) throw new ObjectiveStoreError("unknown_objectiveRecord");
      if (sessionId && node) {
        const session = member.sessionName ?? memberSession(current.id, current.commander.sessionName, index + 1);
        try {
          await settleTurn(objectiveId, member.id);
          const prepare = ctx.consoleControl?.prepareChat;
          if (!prepare) throw new ObjectiveStoreError("capability_unavailable");
          await prepare(sessionId);
          touchLive(sessionId);
          members.push({ id: member.id, role: member.role, session, objectiveId: sessionId, state: "ready" });
        } catch (error) {
          members.push({ id: member.id, role: member.role, session, objectiveId: sessionId, state: "failed", error: failureCode(error) });
        }
        continue;
      }
      if (sessionId && node && observation?.lifecycle === "live") {
        touchLive(sessionId);
        members.push({ id: member.id, role: member.role, session: member.sessionName ?? memberSession(current.id, current.commander.sessionName, index + 1), objectiveId: sessionId, state: "live" });
        continue;
      }
      // 관측이 없는 Objective 은 세울지 판단할 수 없다 — 그 구성원만 건너뛰고 알린다(한 구성원 때문에 개시 전체를 막지 않는다).
      if (sessionId && node) { members.push({ id: member.id, role: member.role, session: member.sessionName ?? memberSession(current.id, current.commander.sessionName, index + 1), objectiveId: sessionId, state: "unknown" }); continue; }
      const used = new Set(current.members.flatMap((candidate) => candidate.sessionName ? [candidate.sessionName] : []));
      let number = index + 1;
      let session = memberSession(current.id, current.commander.sessionName, number);
      while (used.has(session)) session = memberSession(current.id, current.commander.sessionName, ++number);
      // launch 가 없으면 이번 소집의 라우팅 자리로 띄운다. 선택은 비워 두고, 자리가 없으면 그 구성원만 실패한다.
      // 라우팅 판단을 기다리는 사이 사람이 고른 모델이 있으면 그 선택이 라우팅 자리보다 앞선다 — 소집 전 스냅샷이 아니라 지금 값을 읽는다.
      const selected = store.storedMember(objectiveId, member.id);
      const chosen = (objective(objectiveId).members.find((candidate) => candidate.id === member.id) ?? member).launch;
      const seat = chosen ? presetOf(chosen) : routed?.(member.id);
      if (!seat?.model) { members.push({ id: member.id, role: member.role, session, objectiveId: sessionId, state: "failed", error: "gateway_models_unavailable" }); continue; }
      if (superseded()) { members.push({ id: member.id, role: member.role, session, objectiveId: sessionId, state: "failed", error: "delivery_superseded" }); continue; }
      const preset = presetOf(seat);
      // 앞선 기동을 기다리는 동안 바뀐 허용값도 이번 기동부터 반영한다.
      // 새 구성원은 지휘관의 뷰와 무관하게 채팅으로 뜬다. 이미 있는 구성원의 뷰는 바꾸지 않는다.
      const memberCwd = ctx.paths.resolveObjectivePath?.(current.id) ?? store.pending(current.id)?.cwd;
      // 구성원 레코드의 theaterId는 실행 위치의 해시를 유지한다. 보드에 저장한 등록 Theater id를 세션 목록 키로 쓰지 않는다.
      const spawn = (with_: MemberPreset) => launch({ objectiveId, commodoreId: current.commodoreId, cwd: memberCwd, theaterId: memberCwd ? ctx.paths.workspaceHash(memberCwd) : current.theaterId, sessionName: session, ...with_, disableAutoMemory: true, parentObjectiveId: current.id, childSessionId: member.id });
      let launchedId: string;
      try { launchedId = await spawn(preset); }
      catch (error) {
        if (error instanceof ObjectiveStoreError) throw error;
        // 시한(request_timeout)은 거절이 아니다 — 호스트는 기동을 이어 가므로, 그새 자식이 섰으면 고른 모델로 뜬 것이다.
        if (ctx.objectiveRecords.get(member.id)) launchedId = member.id;
        else {
          // 아직 서지 않았다 — 이 구성원만 실패로 알린다. 늦게 서면 다음 muster 가 그 Objective 을 그대로 쓴다.
          members.push({ id: member.id, role: member.role, session, objectiveId: sessionId, state: "failed", error: failureCode(error) });
          continue;
        }
      }
      // 세우는 사이 명단에서 빠졌다. 삭제가 볼 수 없던 기록이므로 여기서 거둔다.
      if (!store.find(objectiveId)?.members.some((candidate) => candidate.id === member.id)) {
        if (ctx.objectiveRecords.get(launchedId)) ctx.objectiveRecords.deleteChild?.(launchedId);
        members.push({ id: member.id, role: member.role, session, objectiveId: launchedId, state: "failed", error: "unknown_member" });
        continue;
      }
      rememberLanguage(launchedId, ctx.objectiveRecords.get(objectiveId)?.objectiveLanguage === "ko" ? "ko" : "en");
      store.memberLaunchState(objectiveId, member.id, { next: null });
      // 전달하려는 소집은 목표 잠금 밖에서 돈다. 기록이 서기 전에 바뀐 모델은 저장만 됐으므로 열기 전에 지금 선택을 적용한다.
      // 기록이 선 뒤의 변경은 그 요청이 스스로 적용한다. 개시의 소집은 이미 잠금 안일 수 있어 여기서 다시 잡지 않는다.
      if (proceed) await orderedObjectiveRequest(objectiveId, async () => {
        const latest = store.storedMember(objectiveId, member.id);
        if (!latest || sameLaunch(latest.launch, selected?.launch)) return;
        try { await reserve(objectiveId, member.id, latest.launch ?? null, selected ?? {}); }
        // 거절된 사유는 reserve가 남긴다. 보드는 실제로 도는 선택으로 되돌린다.
        catch { store.memberLaunchState(objectiveId, member.id, { launch: selected?.launch ?? null, launchBy: selected?.launchBy ?? "human" }); }
      });
      try {
        const prepare = ctx.consoleControl?.prepareChat;
        if (!prepare) throw new ObjectiveStoreError("capability_unavailable");
        if (superseded()) throw new ObjectiveStoreError("delivery_superseded");
        await prepare(launchedId);
        if (superseded()) {
          // 완료·중지의 정리는 아직 열리던 채팅을 놓쳤을 수 있다. 맡길 말이 없으니 바로 거둔다.
          await ctx.consoleControl?.disposeChat?.(launchedId, { ifIdle: true }).catch(() => undefined);
          throw new ObjectiveStoreError("delivery_superseded");
        }
        members.push({ id: member.id, role: member.role, session, objectiveId: launchedId, state: "launched" });
      } catch (error) {
        members.push({ id: member.id, role: member.role, session, objectiveId: launchedId, state: "failed", error: failureCode(error) });
      }
    }
    const broughtUp = members.flatMap((member) => member.state === "live" || member.state === "ready" || member.state === "launched" || member.state === "resumed" ? [member.id] : []);
    if (broughtUp.length) store.noteAssignments(objectiveId, broughtUp);
    store.refresh(objectiveId);
    return members;
  };

  /** 세션 좌표를 이 값으로 — 다음 기동이 읽는다. */
  const patchSessionPreset = (sessionId: string, preset: MemberPreset) => {
    const node = ctx.objectiveRecords.get(sessionId);
    if (node) patchObjective(sessionId, { ...(withSessionPreset(node, preset)) });
  };
  const storedNextOf = (objectiveId: string, sessionId: string): MemberNext | null =>
    sessionId === objectiveId ? store.storedCommanderNext(objectiveId) : (store.storedMember(objectiveId, sessionId)?.next ?? null);
  const writeNextOf = (objectiveId: string, sessionId: string, next: MemberNext | null) => {
    if (sessionId === objectiveId) store.commanderLaunchState(objectiveId, { next });
    else store.memberLaunchState(objectiveId, sessionId, { next });
  };

  /** 떠 있는 채팅의 호스트 좌표 — 실행값과 턴 경계를 기다리는 예약. 포트가 없는 호스트·휴면이면 null. */
  const hostCoordinates = (sessionId: string) => {
    const observation = ctx.consoleControl?.observe(sessionId);
    if (!ctx.consoleControl?.setCoordinates || observation?.lifecycle !== "live") return null;
    return ctx.consoleControl.coordinates?.(sessionId) ?? null;
  };
  /** 미기동은 저장 선택, 기동 뒤에는 실행값·유효 예약을 기준으로 같은 확정을 가른다. 외부에서 달라진 실행값을 저장값으로 덮어 보지 않는다. */
  const matchingSelection = (current: Objective, memberId: string, selection: MemberLaunch | null, before: { readonly launch?: MemberLaunch; readonly next?: MemberNext }): false | { readonly preserveNext: boolean; readonly appliedNext?: boolean; readonly syncNext?: MemberNext } => {
    const node = referenceNode(memberId);
    if (!node) return sameLaunch(before.launch, selection) ? { preserveNext: true } : false;
    const host = hostCoordinates(memberId);
    const pending = host ? host.pending : before.next?.held && !before.next.failed ? before.next : null;
    const target = selection === null ? null : presetOf(selection);
    if (!target?.model) return !pending && sameLaunch(before.launch, selection) ? { preserveNext: false } : false;
    if (pending) {
      if (!samePreset(target, { model: pending.model, effort: pending.effort ?? undefined })) return false;
      if (!host || before.next?.held === "host" && !before.next.failed && samePreset(target, before.next)) return { preserveNext: true };
      // 이미 적용 중일 수 있는 호스트 예약은 다시 요청하지 않는다. 저장 기록과 감시자만 호스트에 맞춘다.
      const was = before.next ? before.next.was : before.launch;
      return { preserveNext: true, syncNext: { model: canonicalModelId(pending.model), ...(pending.effort ? { effort: pending.effort } : {}),
        from: { model: host.model, ...(host.effort ? { effort: host.effort } : {}) }, ...(was ? { was } : {}), held: "host" } };
    }
    const running = host ? { model: host.model, effort: host.effort ?? undefined } : readObjectiveLaunch(node);
    return samePreset(target, running) ? { preserveNext: false, appliedNext: !!before.next && samePreset(before.next, running) } : false;
  };
  /** 호스트가 거절한 좌표 변경 — 자식이 던진 원 예외가 있으면 자르지 않고 응답의 cause 로 싣는다. */
  const coordinatesError = (result: Extract<ConsoleCoordinatesResult, { ok: false }>) =>
    new ObjectiveStoreError(result.error, undefined, result.error === "coordinates_apply_failed" && result.cause ? { cause: result.cause } : undefined);
  const setCoordinates = (sessionId: string, preset: { readonly model: string; readonly effort?: string }) =>
    ctx.consoleControl!.setCoordinates!(sessionId, { model: preset.model, effort: preset.effort ?? null });
  const goalOf = (next: MemberNext) => ({ model: next.model, ...(next.effort ? { effort: next.effort } : {}) });

  /** 메뉴의 후보는 모두 Claude Code 의 모델이다 — 다른 하네스의 세션에 실으면 그 CLI 가 모르는 모델로 깬다. */
  const assertSwitchable = (payload: Record<string, unknown>) => {
    const harness = (payload.session as { harness?: unknown } | undefined)?.harness;
    if (harness !== undefined && harness !== "claude-code") throw new ObjectiveStoreError("coordinates_unsupported");
  };

  /**
   * 지휘관·구성원 세션의 모델 선택 — 휴면이면 세션 좌표를 고치는 것이 곧 적용이다(다음 깨움이 그 값으로 선다).
   * 떠 있는 채팅은 호스트에 맡긴다 — 유휴면 곧바로, 턴이 돌면 그 턴이 닫히는 경계에서 바뀌고 세션 좌표도 그때 호스트가 고친다.
   * 일하는 동안에는 세션 좌표를 미리 고치지 않는다 — 고치면 패널이 옛 프로세스를 새 모델로 말한다. 실행값과 같은 값을 고르면 예약을
   * 거두고, 선택을 비우면 예약만 거둔다. 바꾸지 못한 변경은 오류 코드로 던진다.
   */
  const reserve = async (objectiveId: string, sessionId: string, selection: MemberLaunch | null, before: { readonly launch?: MemberLaunch; readonly next?: MemberNext } = {}) => {
    const node = ctx.objectiveRecords.get(sessionId);
    if (!node) return;
    const isCommander = sessionId === objectiveId;
    const running = presetOf(readObjectiveLaunch(node));
    const target = selection === null ? null : presetOf(selection);
    const was = isCommander ? undefined : (before.next ? before.next.was : before.launch);
    if (target?.model) assertSwitchable(node);
    // 바뀌었다 — 이제 그것이 실행값이다. 실행값은 세션 좌표에만 있어 저장할 것이 없을 수 있다 — 행이 새
    // 실행값을 말하도록 합친 모양을 다시 방송한다.
    const applied = () => { unwatchTarget(sessionId); writeNextOf(objectiveId, sessionId, null); store.refresh(objectiveId); };
    const host = hostCoordinates(sessionId);
    if (host) {
      const live = { model: host.model, ...(host.effort ? { effort: host.effort } : {}) };
      // 고른 값이 없으면(선택 비움) 지금 실행값을 다시 고른다 — 호스트는 그것을 예약을 거두는 것으로 받는다.
      let goal = target?.model ? { ...target, model: target.model } : live;
      let result = await setCoordinates(sessionId, goal);
      // 행만 고르면 메뉴가 지금 강도를 이어 싣는다 — 그 강도가 새 모델의 칩에 없으면 모델 기본으로 보낸다. 사람이 고른 칩은 언제나 그 모델의 것이다.
      if (!result.ok && result.error === "invalid_effort" && goal.effort) {
        goal = { model: goal.model };
        result = await setCoordinates(sessionId, goal);
        if (result.ok && !isCommander && selection?.mode === "model") store.memberLaunchState(objectiveId, sessionId, { launch: { mode: "model", model: goal.model } });
      }
      if (result.ok) {
        if (result.applied === "scheduled") {
          writeNextOf(objectiveId, sessionId, { ...goal, from: live, ...(was ? { was } : {}), held: "host" });
          watch(objectiveId, sessionId);
        } else if (result.applied === "now") applied();
        else { unwatchTarget(sessionId); writeNextOf(objectiveId, sessionId, null); }
        return;
      }
      // 그새 잠들었거나 채팅이 아직 서지 않았다 — 지금 상태에 맞는 길로 바꾼다.
      // 그 밖의 거절은 턴 뒤 실패와 같은 자리(next.failed)에 사유와 원 예외를 남긴다 — 사람의 행과 사령관의 failedSwitches 가 같은 기록을 읽는다.
      // 자동으로 다시 시도하거나 다른 모델로 바꾸지 않는다.
      if (result.error !== "chat_not_active") {
        unwatchTarget(sessionId);
        writeNextOf(objectiveId, sessionId, { ...goal, from: live, ...(was ? { was } : {}), failed: result.error, ...(result.error === "coordinates_apply_failed" && result.cause ? { cause: result.cause } : {}) });
        throw coordinatesError(result);
      }
    }
    // 자식이 없더라도 호스트 좌표 포트로만 바꾼다.
    if (!target?.model || samePreset(target, running)) { unwatchTarget(sessionId); writeNextOf(objectiveId, sessionId, null); return; }
    const goal = { ...target, model: target.model };
    const observation = ctx.consoleControl?.observe(sessionId);
    if (observation?.lifecycle !== "live") { patchSessionPreset(sessionId, goal); applied(); return; }
    // 일하는 중이다(running·awaiting·background, 또는 그새 턴이 시작됐다) — 이번 턴 뒤 예약으로 들고 감시자가 유휴를 기다린다.
    writeNextOf(objectiveId, sessionId, { ...goal, from: running, ...(was ? { was } : {}), held: "plugin" });
    watch(objectiveId, sessionId);
  };

  /** 잠든 지휘관·구성원의 턴 뒤 예약 — 잠든 지금이 그 뒤다. 세션 좌표를 고쳐 다음 깨움이 그 값으로 서게 하고 예약을 거둔다. */
  const settleDormant = (objectiveId: string, sessionId: string): boolean => {
    const next = storedNextOf(objectiveId, sessionId);
    if (!next || next.failed || !next.held) return false;
    patchSessionPreset(sessionId, goalOf(next));
    writeNextOf(objectiveId, sessionId, null);
    watched.delete(sessionId);
    return true;
  };

  /**
   * 턴 뒤 예약의 감시자 — 예약이 있는 동안만 약 1초마다 돈다. 화면이 열려 있지 않아도 바뀌어야 하므로 서버가 관측을 다시 읽는다(플러그인
   * 서버가 받는 활동 이벤트는 없다). 턴은 몇 시간도 걸리므로 마감은 없고, 예약이 사라지거나 구성원·목표가 지워지면 놓는다. 기동 때
   * 저장된 예약으로 다시 건다(resumeReservations). 정산은 수정·취소와 같은 목표 순서 안에서 한다.
   */
  const watched = new Map<string, { readonly objectiveId: string }>();
  let watchTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const WATCH_MS = 1_000;
  const armWatch = () => {
    if (disposed || watchTimer || watched.size === 0) return;
    watchTimer = setTimeout(() => { watchTimer = null; void sweepWatched(); }, WATCH_MS);
  };
  const watch = (objectiveId: string, sessionId: string) => {
    if (!watched.has(sessionId)) watched.set(sessionId, { objectiveId });
    armWatch();
  };
  /** 그 세션 하나의 감시만 놓는다 — 지휘관 예약 취소가 구성원 감시를 지우지 않게 분리한다. */
  const unwatchTarget = (sessionId: string) => { watched.delete(sessionId); };
  /** 그 세션(지휘관이면 목표의 모든 구성원까지)의 감시를 놓는다. */
  const unwatchObjective = (sessionId: string) => {
    for (const [targetId, entry] of watched) if (targetId === sessionId || entry.objectiveId === sessionId) watched.delete(targetId);
  };
  const sweepWatched = async () => {
    for (const [sessionId, entry] of [...watched]) {
      if (disposed) return;
      try { await orderedObjectiveRequest(entry.objectiveId, () => settleTurn(entry.objectiveId, sessionId)); }
      catch { /* 저장이 실패했다 — 다음 틱이 다시 읽는다 */ }
    }
    armWatch();
  };
  /**
   * 턴 뒤 예약 하나를 지금 상태로 정산한다. 잠들었으면 세션 좌표를 고치는 것이 적용이고(사람이 재웠어도), 떠 있는 채팅이면 호스트에
   * 맡긴다. 일하는 중이면 기다린다 — background 도 끝나기를 기다린다. 사람이 그새 재웠다 깨웠어도 세션 좌표는 그대로라
   * 새 프로세스도 옛 모델이다 — 같은 규칙으로 계속 기다리면 된다. 호스트가 든 예약이 사라졌으면 플러그인이 다시 든다.
   */
  const settleTurn = async (objectiveId: string, sessionId: string) => {
    const next = storedNextOf(objectiveId, sessionId);
    const node = ctx.objectiveRecords.get(sessionId);
    if (!next || next.failed || !next.held || !node) { watched.delete(sessionId); return; }
    const goal = goalOf(next);
    const done = (value: MemberNext | null) => { writeNextOf(objectiveId, sessionId, value); store.refresh(objectiveId); watched.delete(sessionId); };
    const failed = (code: string, cause?: MemberNext["cause"]) => done({ ...next, failed: code, ...(cause ? { cause } : {}) });
    const host = hostCoordinates(sessionId);
    if (next.held === "host" && host) {
      const outcome = heldNextOutcome(next, host);
      if (outcome === "applied") done(null);
      // 경계에서 자식이 이 예약을 거절했으면 그 원 예외를 사유로 남긴다. 다른 까닭으로 사라진 예약은 지금처럼 not_applied 다.
      else if (outcome === "not_applied") { const reason = notAppliedFailure(next, host); failed(reason.failed, reason.cause); }
      return;
    }
    const observation = ctx.consoleControl?.observe(sessionId);
    if (observation?.lifecycle === "dormant") { settleDormant(objectiveId, sessionId); store.refresh(objectiveId); return; }
    if (observation?.lifecycle !== "live") return;
    if (host) {
      const result = await setCoordinates(sessionId, goal);
      if (!result.ok) { if (result.error !== "chat_not_active") failed(result.error, result.error === "coordinates_apply_failed" ? result.cause : undefined); return; }
      if (result.applied === "scheduled") writeNextOf(objectiveId, sessionId, { ...next, from: { model: host.model, ...(host.effort ? { effort: host.effort } : {}) }, held: "host" });
      else done(null);
      return;
    }
    // 호스트 좌표가 없는 살아 있는 세션에는 적용할 길이 없다.
    failed("chat_not_active");
  };
  const resumeTargetReservation = (objectiveId: string, sessionId: string) => {
    const next = storedNextOf(objectiveId, sessionId);
    if (!next || next.failed) return;
    if (next.held) {
      // Console과 함께 사라진 채팅 예약은 새 호스트 포트로 다시 적용한다. 실패한 예약은 재시도하지 않는다.
      const host = hostCoordinates(sessionId);
      if (next.held === "host" && !host?.pending && !host?.refused) {
        writeNextOf(objectiveId, sessionId, { ...next, held: "plugin" });
      }
      watch(objectiveId, sessionId);
      return;
    }
    // 「다음 재개」 시절의 옛 예약 — 세션 좌표는 이미 그 값이고, 떠 있던 프로세스는 Console 재시작과 함께 끝났다. 다음 깨움이 그 값으로 선다.
    writeNextOf(objectiveId, sessionId, null);
  };
  const cancelNext = async (objectiveId: string, sessionId: string, next: MemberNext): Promise<Objective> => {
    if (referenceNode(sessionId)) await accessObjective(sessionId);
    editableObjective(objectiveId);
    // 실패 표시와 플러그인이 든 예약은 세션 좌표를 고치지 않았다 — 기록만 거둔다. 호스트가 든 예약은 지금 실행값을 다시 골라 거둔다.
    const host = !next.failed && next.held === "host" ? hostCoordinates(sessionId) : null;
    if (host) {
      // 그새 경계에서 이미 바뀌었다 — 거둘 예약이 없고, 바뀐 값이 그대로 실행값이다.
      if (heldNextOutcome(next, host) === "applied") {
        unwatchTarget(sessionId);
        writeNextOf(objectiveId, sessionId, null);
        store.refresh(objectiveId);
        return objective(objectiveId);
      }
      const result = await setCoordinates(sessionId, { model: host.model, ...(host.effort ? { effort: host.effort } : {}) });
      if (!result.ok && result.error !== "chat_not_active") throw coordinatesError(result);
    }
    unwatchTarget(sessionId);
    return sessionId === objectiveId
      ? store.commanderLaunchState(objectiveId, { next: null })
      : store.memberLaunchState(objectiveId, sessionId, { next: null, launch: next.was ?? null });
  };

  // 후보 UUID 를 별도 이름 공간의 안정 UUID 로 바꾼다. 배치가 재시작되어도 같은 후보는 같은 목표다.
  const followupId = (candidateId: string): string => {
    const hex = createHash("sha256").update(`objectives.followup:${candidateId}`).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  const followupWorkers = new Set<string>();
  const runFollowup = async (objectiveId: string, batchId: string, candidateId: string): Promise<void> => {
    const workerKey = `${objectiveId}:${candidateId}`;
    if (followupWorkers.has(workerKey)) return;
    followupWorkers.add(workerKey);
    try {
      const source = store.find(objectiveId);
      const batch = source ? store.followupBatch(objectiveId, batchId) : null;
      const entry = batch?.items.find((candidate) => candidate.candidateId === candidateId);
      if (!source || !batch || !entry || entry.state !== "creating") return;
      const id = followupId(candidateId);
      try {
        const existing = store.find(id);
        if (existing && (existing.origin?.objectiveId !== objectiveId || existing.origin.candidateId !== candidateId)) throw new ObjectiveStoreError("objective_id_taken");
        // 후보·배치 스냅샷에 옛 criteria 가 남아 있어도 새 목표로 옮기지 않는다. 방식은 저장소의 기본인 Swarm이다.
        const created = existing ?? await service.create({
          commodoreId: source.commodoreId, cwd: ctx.paths.resolveObjectivePath?.(source.id) ?? store.pending(source.id)?.cwd, theaterId: source.theaterId, title: entry.snapshot.title,
          note: entry.snapshot.brief, addedBy: objectiveId,
          ...(source.requestSource ? { requestSource: source.requestSource } : {}),
          origin: { objectiveId, candidateId, batchId, userImpact: entry.snapshot.userImpact, evidence: entry.snapshot.evidence }, objectiveId: id,
        }, { language: batch.launch.language, actor: batch.by });
        if (!store.find(objectiveId)) {
          if (!existing && store.pending(created.id)) store.removePending(created.id);
          return;
        }
        store.followupSettle(objectiveId, batchId, candidateId, { state: "created", objectiveId: created.id, attempted: true });
      } catch (error) {
        const code = error instanceof Error ? error.message : "record_failed";
        try { store.followupSettle(objectiveId, batchId, candidateId, { state: "failed", error: /^[a-z_]{1,64}$/.test(code) ? code : "record_failed", attempted: true }); }
        catch { /* 원본 삭제 또는 저장 실패 — 재시작 때 같은 id 로 다시 확인한다. */ }
      }
    } finally { followupWorkers.delete(workerKey); }
  };

  const sendDirective = async (deliver: () => Promise<boolean>) => {
    if (!(await deliver())) throw new ObjectiveStoreError("launch_failed");
  };

  // ── 항해의 보드 변경 알림 ──
  const criteriaLines = (current: Objective, criteria: readonly Objective["criteria"][number][], mark: string): readonly string[] =>
    criteria.map((criterion) => `${mark} ${current.criteria.findIndex(({ id }) => id === criterion.id) + 1}. ${criterion.text}${criterion.evidence ? ` (${criterion.evidence.type}: ${criterion.evidence.what})` : ""}`);
  const addedLines = (current: Objective, criteria: readonly Objective["criteria"][number][], reason: string) => [...criteriaLines(current, criteria, "+"), reason.trim()].join("\n");
  /** 이미 저장한 보드 변경을 지휘관에게 보낸다. 닿지 않아도 저장은 남고, 사령관은 delivered로 안다. */
  const deliverBoardTurn = async (current: Objective, text: string, words: string | undefined, options?: LaunchOptions): Promise<{ readonly delivered: boolean }> => {
    const authored = authoredWords(words, "steer", options?.actor);
    try {
      await control().request({ kind: "send", objectiveId: current.id, text: withOpenUIFeedback(current.id, text), display: humanWords(words), displayFormat: "markdown", ...(authored ? { humanInput: authored } : {}) });
    } catch (error) {
      console.warn(`[objectives] Voyage board change not delivered: ${failureCode(error)}`);
      return { delivered: false };
    }
    touchLive(current.id);
    clearStopped(current.id);
    return { delivered: true };
  };
  const tellCriteria = async (current: Objective, words: string, turn: (objective: Objective, language: PromptLanguage, words: string) => string, options?: LaunchOptions) => {
    const { delivered } = await deliverBoardTurn(current, turn(current, languageOf(options), words), words, options);
    return { objective: delivered ? store.setEdited(current.id, null) : objective(current.id), delivered };
  };

  /** `recordAs` 가 false 면 구상 요청 행위를 따로 남기지 않는다 — 확장이 같은 손의 `extend` 로 이미 남겼다. */
  const requestPlan = async (objectiveId: string, options?: LaunchOptions, recordAs = true) => {
    const language = languageOf(options);
    let current = objective(objectiveId);
    if (current.done) throw new ObjectiveStoreError("objective_done");
    if (current.executionMode === "swarm") throw new ObjectiveStoreError("swarm_no_plan", undefined, { hint: "Use commence, or promote with Voyage criteria." });
    if (current.executionMode === "voyage") throw new ObjectiveStoreError("voyage_no_plan", undefined, { hint: "Use commence for Voyage." });
    const notice = await openCommander(objectiveId, options);
    rememberLanguage(objectiveId, language);
    store.recordStage(objectiveId, "planned");
    // 구상은 계획과 메모만이다 — 임무 수행도, 담당 기동도 「시작」이 한다.
    if (!current.planning) current = store.setPlanning(objectiveId, true);
    current = store.setCriteriaOpen(objectiveId, true);
    const firstWake = neverStarted(objectiveId);
    if (firstWake) current = store.setEdited(objectiveId, null);
    await sendDirective(() =>
      send(objectiveId, planTurn(current, language, options?.actor), humanWords(current.planRequest), true, authoredWords(current.planRequest, "plan", current.planRequestBy ?? options?.actor)));
    if (firstWake) announceStarted(objectiveId);
    // 요청이 지휘관에게 닿은 뒤에만 누가 구상을 청했는지 남긴다. 행위자를 받지 않은 호출은 사람의 것이다(옛 관례와 같다).
    if (recordAs) current = store.recordStage(objectiveId, "planned", options?.actor ?? "human");
    current = clearStopped(objectiveId);
    return { objective: current, objectiveId: objectiveId, ...(notice ? { notice } : {}) };
  };

  /** 지휘관 통지의 거절 — 호스트의 오류 코드와 메시지를 자르거나 요약하지 않는다. */
  const notificationFailureOf = (error: unknown): { code: string; message: string } => {
    const message = error instanceof Error ? error.message : String(error);
    const code = error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code : /^[a-z_]{1,64}$/.test(message) ? message : "notification_delivery_failed";
    return { code, message };
  };
  /**
   * 사람 화면의 실패 표시. 플러그인 서버는 활동 사건을 받지 않으므로 — 예약 감시와 같은 이유 — live 인 지휘관·구성원만
   * 모아 WATCH_MS 마다 observe 를 다시 읽는다. 방송은 deriveFailedOutcome 이 실패 ↔ 실패 아님으로 바뀔 때만 하고, 그 목표 하나만 한다.
   * 대상이 없으면 타이머를 걸지 않는다.
   */
  const lastOutcomes = new Map<string, "failed" | undefined>();
  // 정산한 턴 좌표·보고 시각·실패·무보고는 구성원 레코드(objective.json)에 둔다 — 재시작 뒤에도 같은 턴을 다시 알리지 않고 표시가 남는다.
  /** 보드를 거쳐 사람이 그 구성원에게 말했다 — 그 말로 열린 다음 턴은 사람에게 답하는 턴이다(한 번 쓰고 지운다). */
  const personPrompts = new Set<string>();
  /**
   * 구성원이 이번 턴에 보낸 메시지를 호스트가 관측한 가장 늦은 시각과 지난 턴을 정산한 시각. 보고는 턴이 닫힐 때가 아니라 보낸 때로 센다 —
   * 보고 뒤 같은 턴이 닫히기 전에 들어온 새 발주를 그 보고가 갚은 것으로 읽지 않게. 관측이 없으면(호스트 밖 상대·재시작) 정산 시각으로 센다.
   */
  const turnSends = new Map<string, number>();
  const settledAt = new Map<string, number>();
  const sameTurn = (a: { readonly generation?: string; readonly revision: number } | undefined, b: { readonly generation?: string; readonly revision: number }) =>
    !!a && a.generation === b.generation && a.revision === b.revision;
  // 종료 이벤트만 회복을 연다. Polling과 재시작 시 읽은 과거 출력은 표시용이다.
  type CommanderEnd = { generation: string; revision: number; recovery: "clear" | "attempted" | "reported"; delivery?: Promise<void> };
  const commanderEnds = new Map<string, CommanderEnd>();
  const recoverCommander = (event: ConsoleTurnEnd, current: Objective) => {
    const { generation, output: { revision, outcome, failure, report } } = event;
    const id = current.id;
    const host = ctx.consoleControl;
    if (!host || generation === undefined || revision === undefined || host.observe(id)?.generation !== generation) return;
    const previous = commanderEnds.get(id);
    if (previous?.generation === generation) {
      if (revision <= previous.revision) return;
      // 재기상 전달이 아직 확정되지 않았다면 다음 종료를 기다렸다 판정한다. 앞선 전송보다 먼저 열린 다른 턴의 실패를 재시도 실패로 세지 않는다.
      if (previous.delivery) {
        void previous.delivery.then(() => {
          const latest = store.find(id);
          if (!disposed && latest) recoverCommander(event, latest);
        });
        return;
      }
    }
    const recovery = outcome === "failed" && previous?.generation === generation ? previous.recovery : "clear";
    const ended: CommanderEnd = { generation, revision, recovery };
    commanderEnds.set(id, ended);
    if (outcome !== "failed" || recovery === "reported" || !canAutoContinue(current)) return;
    if (recovery === "attempted") {
      ended.recovery = "reported";
      resumeFailed(current, new ObjectiveStoreError("commander_retry_failed"));
      return;
    }
    if (report?.pendingWork || !transientModelFailure(failure)) return;
    const coordinates = host.coordinates?.(id);
    if (!coordinates || coordinates.pending) return;
    const canDeliver = () => {
      const board = store.find(id);
      const observed = host.observe(id);
      const latest = host.coordinates?.(id);
      return !!board && canAutoContinue(board) && commanderEnds.get(id) === ended
        && !pending.has(id) && !ctx.objectiveRecords.isTransitioning?.(id)
        && observed?.lifecycle === "live" && observed.activity === "idle" && observed.attention.kind === "none"
        && observed.generation === generation && observed.output.outcome === "failed" && observed.output.revision === revision
        && !!latest && !latest.pending && latest.model === coordinates.model && latest.effort === coordinates.effort;
    };
    // 턴 종료 콜백 뒤에야 host가 활동·예약 좌표를 정산하고 기존 큐를 푼다.
    const timer = setTimeout(() => {
      if (!canDeliver()) return;
      const ko = ctx.objectiveRecords.get(id)?.objectiveLanguage === "ko";
      const display = ko ? "일시적인 모델 오류로 끊긴 작업을 한 번 이어갑니다." : "Continuing once after a temporary model error.";
      const text = `${display}\n\n${ko
        ? "보드와 이미 남긴 결과, 진행 중인 작업을 확인하고 남은 일만 이어가세요. 끝난 작업이나 이미 보낸 발주는 반복하지 마세요."
        : "Check the board, existing results, and work in progress, then continue only what remains. Do not repeat completed work or dispatches already sent."}`;
      ended.delivery = host.request({ kind: "send", objectiveId: id, text, display, liveOnly: true }, canDeliver).then(() => {
        ended.recovery = "attempted";
      }, (error: unknown) => {
        if (failureCode(error) === "delivery_superseded" || !canDeliver()) return;
        ended.recovery = "reported";
        resumeFailed(current, new ObjectiveStoreError("commander_retry_failed"));
      }).finally(() => {
        delete ended.delivery;
      });
    }, 0);
    timer.unref?.();
  };
  let unsubscribeTurnEnds: (() => void) | null = null;
  const outcomeWatched = new Map<string, string>();
  let outcomeTimer: ReturnType<typeof setTimeout> | null = null;
  const dropOutcome = (sessionId: string) => {
    commanderEnds.delete(sessionId);
    lastOutcomes.delete(sessionId);
    outcomeWatched.delete(sessionId);
    turnSends.delete(sessionId);
    settledAt.delete(sessionId);
    if (outcomeWatched.size === 0) { unsubscribeTurnEnds?.(); unsubscribeTurnEnds = null; }
  };
  const forgetOutcome = (sessionId: string) => {
    store.settleMemberFailure(sessionId, null);
    store.settleMemberUnreported(sessionId, null);
    pendingOpenUIFeedback.delete(sessionId);
    dropOutcome(sessionId);
    for (const [id, objectiveId] of [...outcomeWatched]) if (objectiveId === sessionId) {
      store.settleMemberFailure(id, null);
      store.settleMemberUnreported(id, null);
      dropOutcome(id);
    }
  };
  const syncOutcome = (objectiveId: string, sessionId: string, snapshot?: ConsoleObjectiveObservation): boolean => {
    const observation = snapshot ?? observeBoard(sessionId);
    const live = !!observation && observation.lifecycle === "live";
    if (!live) {
      const removeFailed = lastOutcomes.has(sessionId) && lastOutcomes.get(sessionId) === "failed";
      dropOutcome(sessionId);
      return removeFailed;
    }
    outcomeWatched.set(sessionId, objectiveId);
    const next = deriveFailedOutcome(observation);
    const seen = lastOutcomes.has(sessionId);
    let changed = (seen || next !== undefined) && lastOutcomes.get(sessionId) !== next;
    lastOutcomes.set(sessionId, next);
    const current = store.find(objectiveId);
    const member = sessionId === objectiveId ? undefined : current?.members.find((entry) => entry.id === sessionId);
    const outcome = observation.output?.outcome;
    // 수신 — 발주 뒤 구성원이 일을 집어 든 것을 처음 본 시각. 턴이 돌거나(작업·대기·백그라운드) 발주 뒤 새 턴이 닫히면 그 말을 받은 것이다.
    const dispatch = member ? store.memberDispatch(sessionId) : null;
    if (member && dispatch && dispatch.receivedAt === null) {
      const settled = store.memberTurn(sessionId);
      const newTurn = (outcome === "failed" || outcome === "succeeded" || outcome === "completed")
        && (!settled || settled.generation !== observation.generation || (observation.output.revision ?? 0) > settled.revision);
      if (observation.activity === "running" || observation.activity === "background" || observation.activity === "awaiting" || newTurn) {
        store.recordReceipt(sessionId, Math.max(quietNow(), dispatch.at));
        changed = true;
      }
    }
    if (member && current && !current.done && (outcome === "failed" || outcome === "succeeded" || outcome === "completed")) {
      const previous = store.memberTurn(sessionId);
      const revision = observation.output.revision ?? 0;
      const generation = observation.generation;
      if (!previous || previous.generation !== generation || revision > previous.revision) {
        // 시도 전에 좌표를 소비한다. polling·종료 이벤트 중복이나 전송 거절에 자동 재시도하지 않는다.
        const turn = { ...(generation !== undefined ? { generation } : {}), revision };
        store.setMemberTurn(sessionId, turn);
        const language: PromptLanguage = ctx.objectiveRecords.get(objectiveId)?.objectiveLanguage === "ko" ? "ko" : "en";
        // 실패 없이 닫힌 턴이 아무에게도 말을 남기지 못했다 — 보고 기대(빚)가 있을 때만 경보한다(기준 13과 같은 「기대 없으면 경보 없음」).
        // 기대 = 열린 배정 임무의 배정 시각과 지휘관의 마지막 발주 중 늦은 쪽. 빚 = 그 기대 뒤로 구성원이 아직 메시지를 전달하지 않았다.
        // 사람의 턴(입력창, 또는 보드를 거친 사람의 말)은 사람에게 답하는 턴이라 지휘관 보고 기대를 만들지 않는다. 다시 깨어날 일(백그라운드
        // 작업·깨움 예약)을 남긴 턴도 아니다. 표면이 보고를 싣지 않으면(터미널) 모른다는 뜻이다. 같은 빚에는 통지를 한 번만 보낸다.
        const report = outcome === "failed" ? undefined : observation.output.report;
        // 사람의 말 표식은 결과와 상관없이 그 말이 연 턴이 정산될 때 거둔다 — 실패로 닫힌 턴 뒤의 조용한 정지를 사람에게 답한 턴으로 잘못 읽지 않게.
        const personPrompted = personPrompts.delete(sessionId);
        const personTurn = !!report && (report.byPerson || personPrompted);
        settledAt.set(sessionId, quietNow());
        const assignedAt = Math.max(-1, ...current.missions.flatMap((mission) => mission.member === member.id && !mission.done ? [mission.assignmentTs ?? 0] : []));
        const expectedAt = assignedAt < 0 ? -1 : Math.max(assignedAt, store.memberDispatch(sessionId)?.at ?? -1);
        const reported = (store.memberDelivered(sessionId) ?? -1) >= expectedAt && expectedAt >= 0;
        const silent = !!report && !personTurn && !report.pendingWork && !reported && objectiveUnderway(current)
          && expectedAt >= 0 && expectsReport(current.stoppedAt, expectedAt);
        if (silent && store.unreportedNoticeFor(sessionId) === expectedAt && member.unreported) {
          // 이미 알린 같은 빚의 다음 조용한 턴 — 표시는 두고 다시 알리지 않는다. 새 발주·새 배정이 기대를 옮기면 다시 울린다.
        } else if (silent) {
          // 사유 칸 — 판정한 출처가 있을 때만 채운다. 광고 도구에 보고 도구가 없는 세션이면 그것이 사유다(55965e0d 의 한도 판정도 같은 칸).
          const reason = lacksReportTool(ctx.consoleControl?.advertisedTools?.(sessionId) ?? null) ? { code: "no_report_tool" } : null;
          const unreported: ObjectiveMemberUnreported = { at: quietNow(), ...(report.answer !== undefined ? { lastMessage: report.answer } : {}), reason };
          store.settleMemberUnreported(sessionId, unreported);
          store.setUnreportedNoticeFor(sessionId, expectedAt);
          const notice = memberUnreportedTurn(current, member, unreported, language);
          void requestSend(objectiveId, notice, notice).catch((error: unknown) => {
            if (disposed || !sameTurn(store.memberTurn(sessionId), turn)) return;
            store.recordMemberNotificationFailure(sessionId, notificationFailureOf(error), "unreported");
            store.refresh(objectiveId);
          });
          changed = true;
        } else if (member.unreported && report && (!personTurn || reported)) {
          // 사람에게 답만 한 턴은 그 빚을 갚지 않는다 — 표시는 보고·외부 대기·빚 해소 때만 거둔다. 사람이 연 턴이라도 보고가 닿았으면 빚을 갚았으니 거둔다.
          // 보고를 관측하지 않는 턴(터미널·실패로 닫힌 턴)은 갚았다는 증거가 아니다 — 표시를 두고, 같은 빚을 다시 알리지도 않는다.
          store.settleMemberUnreported(sessionId, null);
          changed = true;
        }
        const dispatchAt = store.memberDispatch(sessionId)?.at ?? -1;
        const repliedAt = store.memberDelivered(sessionId) ?? -1;
        const idleKey = `${dispatchAt}:${generation ?? ""}:${revision}`;
        // 멈춘 목표는 구성원 실패·유휴 알림으로 지휘관을 다시 깨우지 않는다 — 실패 기록만 남긴다.
        const stopped = current.stoppedAt !== null || stopping.has(objectiveId);
        if (outcome !== "failed" && !silent && !stopped && dispatchAt >= 0 && repliedAt < dispatchAt && idleNotified.get(sessionId) !== idleKey) {
          idleNotified.set(sessionId, idleKey);
          const idle = language === "ko"
            ? `구성원 「${member.role}」(${member.id})의 턴이 ${outcome}으로 끝났고, 그 발주 이후 지휘관에게 온 메시지는 없다.`
            : `Member "${member.role}" (${member.id}) ended its turn (${outcome}) without a message to the Commander since that dispatch.`;
          void requestSend(objectiveId, idle, idle).catch(() => undefined);
        }
        if (outcome === "failed") {
          // 정지 호출 중 런타임이 취소(cancelled)를 실패로 올린 경우 구성원 실패로 기록하지 않는다.
          if (stopping.has(objectiveId) && observation.output.failure?.error === "cancelled") {
            return changed;
          }
          const failure = store.settleMemberFailure(sessionId, observation.output.failure ?? { error: "unknown" })!;
          if (!stopped) {
            const notice = memberFailureTurn(current, member, failure, language);
            void requestSend(objectiveId, notice, notice).catch((error: unknown) => {
              // 늦은 거절이 다음 턴·회복·제거 이후의 실패 상태를 덮지 않는다. 좌표는 되돌리지 않는다.
              if (disposed || !sameTurn(store.memberTurn(sessionId), turn)) return;
              store.recordMemberNotificationFailure(sessionId, notificationFailureOf(error));
              store.refresh(objectiveId);
            });
          }
          changed = true;
        } else if (store.memberFailure(sessionId)) {
          store.settleMemberFailure(sessionId, null);
          changed = true;
        }
      }
    }
    return changed;
  };
  const sweepOutcomes = () => {
    if (disposed) return;
    const changed = new Set<string>();
    for (const [sessionId, objectiveId] of [...outcomeWatched]) {
      const current = store.find(objectiveId);
      const belongs = !!current && !current.archived && !current.done && (sessionId === current.id || current.members.some((member) => member.id === sessionId));
      if (!belongs) {
        dropOutcome(sessionId);
        continue;
      }
      if (syncOutcome(objectiveId, sessionId)) changed.add(objectiveId);
    }
    for (const objectiveId of changed) store.refresh(objectiveId);
    const pending = new Set<string>();
    for (const [, objectiveId] of outcomeWatched) {
      const current = store.find(objectiveId);
      if (current?.consultations.some((entry) => entry.delivery === "pending")) pending.add(objectiveId);
    }
    for (const objectiveId of pending) void deliverConsultations(objectiveId);
  };
  const armOutcomeWatch = () => {
    if (disposed || outcomeWatched.size === 0) return;
    if (!unsubscribeTurnEnds) unsubscribeTurnEnds = ctx.consoleControl?.subscribeTurnEnds?.((event) => {
      if (disposed) return;
      const current = outcomeOwner(event.objectiveId);
      const observed = ctx.consoleControl?.observe(event.objectiveId);
      if (!current || !observed) return;
      const snapshot: ConsoleObjectiveObservation = { ...observed, activity: "idle", lifecycle: "live", generation: event.generation ?? observed.generation, output: event.output };
      // 지휘관 턴 끝 — 최종 응답 원문에서 다음 입력용 OpenUI 되먹임을 모은다(최신 턴이 기준이라 빠진 것이 없으면 거둔다).
      // 성공 턴은 이어서 저널 꼬리로 턴 전체 assistant 텍스트를 모아 넓힌다(도구 호출 앞 블록·관측 꼬리 절단 대책).
      // 실패·중단 턴은 최종 원문만 쓴다. 저널이 없거나 범위를 못 잡으면 최종 원문 판정을 그대로 둔다.
      if (event.objectiveId === current.id) {
        const reply = event.output.report?.answer ?? event.output.failure?.last_assistant_message;
        if (typeof reply === "string") {
          const note = openUIFeedbackNote(reply);
          if (note === null) pendingOpenUIFeedback.delete(current.id);
          else pendingOpenUIFeedback.set(current.id, note);
          if (event.output.report?.answer !== undefined) void broadenOpenUIFeedback(current.id, note);
        }
      }
      if (syncOutcome(current.id, event.objectiveId, snapshot)) {
        store.refresh(current.id);
        // 콜백 안에서는 방금 끝난 턴이 아직 관측에 없다. 실패가 다음 사건까지 묻히지 않게 정산된 뒤 한 번 더 알린다.
        if (deriveFailedOutcome(snapshot)) setTimeout(() => { if (!disposed && store.find(current.id)) store.refresh(current.id); }, 0).unref?.();
      }
      if (event.objectiveId === current.id) {
        void deliverConsultations(current.id);
        recoverCommander(event, current);
      }
    }) ?? null;
    if (outcomeTimer) return;
    outcomeTimer = setTimeout(() => {
      outcomeTimer = null;
      try { sweepOutcomes(); }
      catch { /* 다음 틱이 다시 읽는다. 감시가 깨져도 기동·전달은 그대로다. */ }
      armOutcomeWatch();
    }, WATCH_MS);
    outcomeTimer.unref?.();
  };
  const outcomeOwner = (sessionId: string): Objective | null => {
    const current = store.find(sessionId) ?? store.findMember(sessionId)?.objective ?? null;
    if (!current || current.archived || current.done) return null;
    if (sessionId !== current.id && !current.members.some((member) => member.id === sessionId)) return null;
    return current;
  };
  touchLive = (sessionId) => {
    if (disposed) return;
    const current = outcomeOwner(sessionId);
    if (!current) {
      dropOutcome(sessionId);
      return;
    }
    if (syncOutcome(current.id, sessionId)) store.refresh(current.id);
    armOutcomeWatch();
  };
  const scanLiveOutcomes = () => {
    if (disposed) return;
    const changed = new Set<string>();
    for (const current of store.all()) {
      if (current.archived || current.done) continue;
      for (const sessionId of [current.id, ...current.members.map((member) => member.id)]) {
        if (syncOutcome(current.id, sessionId)) changed.add(current.id);
      }
    }
    for (const objectiveId of changed) store.refresh(objectiveId);
    for (const current of store.all()) if (current.consultations.some((entry) => entry.delivery === "pending")) void deliverConsultations(current.id);
    armOutcomeWatch();
    armHeldWatch();
  };

  /**
   * 무보고 깨움 — 배정된 준비 임무가 있으면 WATCH_MS 마다 같은 quietSince 로 살핀다.
   * 지휘관이 일하는 중이면 이번 틱은 건너뛰고, 보낸 뒤에만 그 침묵을 끝난 것으로 남긴다. 구성원에게는 보내지 않는다.
   * 대상이 없으면 타이머를 걸지 않는다.
   */
  const reportQuietMs = serviceOptions.reportQuietMs ?? REPORT_QUIET_MS;
  const quietNow = serviceOptions.now ?? (() => Date.now());
  const idleNotified = new Map<string, string>();
  const channelNotice = (language: PromptLanguage, server: string): string => {
    const reply = recipientReplyTool(server);
    return language === "ko"
      ? `이 목표에서 SendMessage와 ListAgents는 없다. ${reply} 도구가 통로다. 지휘관은 to "commander", 구성원은 로스터 id 또는 역할이다. 세션 이름은 주소가 아니다.`
      : `SendMessage and ListAgents are no longer available in this objective. The ${reply} tool is the channel. Address the Commander with to "commander" and a member with their roster id or role. Session names are not addresses.`;
  };
  /**
   * 모델이 읽는 문면. 화면 말풍선(`display`)은 본문만 남긴다.
   * 첫 줄은 자동 작명이 이 프롬프트를 제목으로 삼지 않게 하는 표식이기도 하다(`auto-name.ts`).
   */
  const relayModelText = (from: ObjectiveMessageParty, role: string, messageId: string, replyTo: string | undefined, body: string, notice: string | null, server: string): string => {
    const safeRole = role.replace(/[\r\n\]]/g, " ").replace(/\s+/g, " ").trim() || "member";
    const who = from.kind === "commander" ? "the Commander" : `member ${safeRole} (${from.memberId})`;
    // 받는 이가 자기 턴 글로만 답하고 message 를 부르지 않으면 상대 원장에 보고 줄이 없다. 답장 주소를 첫 줄에 적는다.
    // 역할은 겹치거나 safeRole 로 달라지거나 "commander" 일 수 있다. 구성원 답장 주소는 id 만 쓴다.
    const replyAddress = from.kind === "commander" ? "commander" : from.memberId;
    const roleNote = from.kind === "member" ? ` (${safeRole.replace(/"/g, "")})` : "";
    const head = [`[message from ${who} — reply with the ${recipientReplyTool(server)} tool, to: "${replyAddress}"${roleNote}]`, `messageId: ${messageId}`, ...(replyTo ? [`replyTo: ${replyTo}`] : [])].join("\n");
    return notice ? `${head}\n\n${notice}\n\n${body}` : `${head}\n\n${body}`;
  };
  const partyId = (party: ObjectiveMessageParty): string | null => party.kind === "member" ? party.memberId : null;
  const sameParty = (a: ObjectiveMessageParty, b: ObjectiveMessageParty): boolean => a.kind === b.kind && partyId(a) === partyId(b);
  /** 권한·입력 대기 중에는 PTY Enter가 선택지를 확정하므로 넣지 않는다. 작업 중 턴에는 넣는다. */
  const CERTAIN_CONSULTATION_BUSY = new Set(["session_awaiting_input", "objectiveRecord_busy", "objective_busy"]);
  const consultationChains = new Map<string, Promise<void>>();
  const runConsultationDelivery = async (objectiveId: string): Promise<void> => {
    if (disposed || !ctx.consoleControl) return;
    const current = store.find(objectiveId);
    if (!current || current.archived || current.removed || current.done || current.stoppedAt !== null) return;
    const waiting = current.consultations.filter((entry) => entry.reply && entry.delivery === "pending");
    if (!waiting.length) return;
    if (attentionBlocks(objectiveId) || ctx.objectiveRecords.isTransitioning?.(objectiveId)) return;
    let observation = ctx.consoleControl.observe(objectiveId);
    if (!observation) return;
    // 작업 중(running/background)인 지휘관에게도 steer처럼 바로 싣는다. 끼어들면 안 되는 입력·권한 대기만 보류한다.
    if (observation.lifecycle === "live" && observation.activity === "awaiting") {
      touchLive(objectiveId);
      return;
    }
    if (observation.lifecycle === "dormant") return;
    for (const consult of waiting) {
      const fresh = store.find(objectiveId);
      const row = fresh?.consultations.find((entry) => entry.id === consult.id);
      if (!fresh || fresh.archived || fresh.removed || fresh.done || fresh.stoppedAt !== null) return;
      if (!row?.reply || row.delivery !== "pending") continue;
      if (!store.claimConsultationSend(objectiveId, row.id)) continue;
      try {
        const text = consultationNotice(row.reply.kind, row.id, decisionsChangedForConsult(fresh.decisions, row));
        await control().request({ kind: "send", objectiveId, text, display: text });
        store.submitConsultationSend(objectiveId, row.id);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (CERTAIN_CONSULTATION_BUSY.has(code)) {
          store.releaseConsultationSend(objectiveId, row.id);
          touchLive(objectiveId);
        }
        else store.failConsultationSend(objectiveId, row.id);
        return;
      }
    }
  };
  const deliverConsultations = (objectiveId: string): Promise<void> => {
    const previous = consultationChains.get(objectiveId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => disposed ? undefined : runConsultationDelivery(objectiveId));
    const tracked = next.finally(() => { if (consultationChains.get(objectiveId) === tracked) consultationChains.delete(objectiveId); });
    consultationChains.set(objectiveId, tracked);
    return tracked;
  };
  const attentionBlocks = (sessionId: string): boolean => {
    const kind = ctx.consoleControl?.observe(sessionId)?.attention?.kind;
    return kind === "input" || kind === "permission" || kind === "failure";
  };
  const holdableDelivery = (error: unknown): boolean => {
    const code = failureCode(error);
    return code === "objectiveRecord_busy" || code === "session_awaiting_input" || code === "objective_busy" || code === "terminal_unavailable" || code === "request_timeout" || code === "slot_taken" || code === "capability_unavailable" || code === "not_dormant";
  };
  /**
   * 받는 세션에 한 통을 넣고 그 결과를 기록에 남긴다. 기록이 이미 있을 때 부른다. 못 넣으면 held.
   * 잠든 터미널은 재개하고, 아직 없는 구성원은 muster로 세운 뒤 넣는다. 목표 잠금 밖에서 돌므로, 기다리는 사이 중지·완료·구성원
   * 삭제가 지나갔는지는 `canDeliver`로 보내기 직전까지 다시 본다.
   */
  const pushToSession = async (objectiveId: string, targetId: string, memberId: string | null, message: { readonly messageId: string; readonly text: string; readonly replyTo?: string; readonly from: ObjectiveMessageParty }, speaker: { readonly objectiveId: string; readonly title: string }, canDeliver: () => boolean): Promise<ObjectiveMessageDelivery> => {
    if (ctx.objectiveRecords.isTransitioning?.(targetId) || attentionBlocks(targetId)) return "held";
    const observation = ctx.consoleControl?.observe(targetId);
    const node = referenceNode(targetId);
    if (!node && !observation) {
      try {
        if (memberId === null) {
          await ensureCommander(objectiveId);
        } else {
          const mustered = await muster(objectiveId, () => new Set([memberId]), canDeliver);
          // 라우팅이 모델을 주지 못한 구성원에게는 전달하지 않는다 — 조용히 미뤄 두지 않고 보낸 쪽에 그 사유를 돌려준다.
          const failure = mustered.find((entry) => entry.id === memberId && entry.state === "failed");
          if (failure?.error === "gateway_models_unavailable") throw routingUnavailable();
          if (failure) throw new ObjectiveStoreError(failure.error ?? "launch_failed", undefined, { hint: "Message held. Consult the Commodore or reassign the work." });
        }
      } catch (error) {
        if (!canDeliver() || holdableDelivery(error)) return "held";
        throw error;
      }
      if (!canDeliver()) return "held";
      if (!referenceNode(targetId) && ctx.consoleControl?.observe(targetId)?.lifecycle !== "live") return "held";
    }
    const before = ctx.consoleControl?.observe(targetId);
    if (!before && !node) return "held";
    if (attentionBlocks(targetId) || ctx.objectiveRecords.isTransitioning?.(targetId)) return "held";
    // 레코드 표식은 이 빌드의 create/createChild 전부(UI 런처·채팅·터미널·구성원)에 있다. channelTold 는 그 표식이 없는 예전 세션에 안내를 한 번 보낸 뒤의 기록이다.
    const told = store.channelTold(objectiveId, targetId) || messageChannelKnown(ctx.objectiveRecords.get(targetId));
    const body = message.text;
    const ownerBoard = store.find(objectiveId);
    const mode = ownerBoard?.executionMode;
    const memberRole = memberId !== null ? ownerBoard?.members.find((m) => m.id === memberId)?.role ?? "member" : null;
    const isMemberFresh = !ctx.consoleControl?.handlesOpeningNotice && memberId !== null && memberRole !== null && ctx.consoleControl?.isNextOpenFresh?.(targetId) === true;
    const freshNotice = isMemberFresh && memberRole !== null
      ? memberFreshTurnNotice(objectiveId, memberRole, ctx.objectiveRecords.get(objectiveId)?.objectiveLanguage === "ko" ? "ko" : "en", mode)
      : "";
    if (isMemberFresh) ctx.consoleControl?.consumeFreshNotice?.(targetId);
    // 받는 세션의 역할 서버 — 옛 목표의 지휘관은 fleet-commander, Swarm과 항해의 지휘관은 fleet-swarm-commander, 구성원은 fleet-member.
    const roleServer = memberId === null
      ? (runsWithoutMissions(mode) ? FLEET_SWARM_COMMANDER_MCP_SERVER : FLEET_COMMANDER_MCP_SERVER)
      : FLEET_MEMBER_MCP_SERVER;
    const text = relayModelText(message.from, speaker.title, message.messageId, message.replyTo, body, told ? null : channelNotice(ctx.objectiveRecords.get(objectiveId)?.objectiveLanguage === "ko" ? "ko" : "en", roleServer), roleServer);
    // 채팅이 접히며 자식에게 건네지지 못한 말은 전달된 것이 아니다. 기록을 되돌려 다음에 다시 보낸다.
    let undelivered = false;
    const onUndelivered = () => {
      undelivered = true;
      try { store.setMessageDelivery(objectiveId, message.messageId, "held"); } catch { return; /* 목표가 지워졌다. */ }
      armHeldWatch();
    };
    try {
      await control().request({
        kind: "send", objectiveId: targetId, text: memberId === null ? withOpenUIFeedback(targetId, text) : `${freshNotice}${text}`, display: body, displayFormat: "markdown",
        rosterSpeaker: speaker,
      }, canDeliver, onUndelivered);
    } catch (error) {
      if (failureCode(error) === "delivery_superseded" || holdableDelivery(error)) return "held";
      throw error;
    }
    if (undelivered) return "held";
    const delivery: ObjectiveMessageDelivery = !before ? "woke" : before.activity === "running" || before.activity === "background" ? "steered" : "next_turn";
    store.setMessageDelivery(objectiveId, message.messageId, delivery);
    if (!told) store.markChannelTold(objectiveId, targetId);
    touchLive(targetId);
    return delivery;
  };
  /**
   * 다시 넣을 수 있는 보류만 센다. 구성원이 로스터에서 빠졌거나 목표가 끝난 뒤의 구성원 행은 기록으로 남기되 다시 넣지 않는다.
   * 지휘관 행은 끝난 목표에도 relay 가 허용하는 것과 같이 재시도한다.
   */
  const canRetry = (current: Objective, message: { readonly to: ObjectiveMessageParty }): boolean => {
    if (current.archived || current.removed) return false;
    if (current.stoppedAt !== null || stopping.has(current.id)) return false;
    const to = message.to;
    if (to.kind === "commander") return true;
    return !current.done && current.members.some((member) => member.id === to.memberId);
  };
  /** 멈춤을 푼다. 멈춘 동안 보류된 메시지는 이때부터 다시 넣을 수 있다. */
  const clearStopped = (objectiveId: string): Objective => {
    const current = store.setStopped(objectiveId, false);
    armHeldWatch();
    return current;
  };
  // 수신 세션마다 한 줄. relay 의 첫 시도와 flush 가 같은 줄을 써서, 느린 전달 중에 다음 틱이 같은 말을 다시 넣지 않는다.
  const targetChain = new Map<string, Promise<void>>();
  const enqueueTarget = (targetId: string, run: () => Promise<void>): Promise<void> => {
    const previous = targetChain.get(targetId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => disposed ? undefined : run());
    const tracked = next.finally(() => { if (targetChain.get(targetId) === tracked) targetChain.delete(targetId); });
    targetChain.set(targetId, tracked);
    return tracked;
  };
  /**
   * 그 세션 앞의 보류를 보낸 순서대로 넣는다. 하나라도 못 넣으면 거기서 멈춘다. 뒤 메시지가 앞으로 새지 않는다.
   * `through`를 주면 그 메시지까지만 넣는다. 다시 넣을 수 없는 거절은 던지고 기록은 held로 남긴다.
   */
  const flushTarget = async (sessionId: string, through?: string): Promise<void> => {
    const owner = store.find(sessionId) ?? store.findMember(sessionId)?.objective;
    if (!owner) return;
    const queued = store.heldMessages(owner.id)
      .filter((message) => (message.to.kind === "commander" ? owner.id : message.to.memberId) === sessionId && canRetry(owner, message))
      .sort((a, b) => a.at - b.at);
    if (through && !queued.some((message) => message.messageId === through)) return;
    for (const message of queued) {
      if (disposed) return;
      const freshOwner = store.find(owner.id);
      const fresh = store.messages(owner.id).find((entry) => entry.messageId === message.messageId);
      if (!freshOwner || !fresh || fresh.delivery !== "held" || !canRetry(freshOwner, fresh)) continue;
      const speakerId = fresh.from.kind === "commander" ? freshOwner.id : fresh.from.memberId;
      const role = fresh.from.kind === "commander" ? "Commander" : freshOwner.members.find((member) => member.id === speakerId)?.role ?? "member";
      const canDeliver = () => {
        const latest = store.find(owner.id);
        return !disposed && !!latest && canRetry(latest, fresh);
      };
      const delivery = await pushToSession(owner.id, sessionId, fresh.to.kind === "member" ? fresh.to.memberId : null, fresh, { objectiveId: speakerId, title: role }, canDeliver);
      if (delivery === "held" || fresh.messageId === through) return;
    }
  };
  // 보류 재시도는 live 턴 감시와 따로다. 재시작 뒤 휴면인 수신은 outcomeWatched 에 들어가지 않아, 그 루프만 믿으면 기록이 영원히 held 로 남는다.
  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  const hasHeld = (): boolean => store.all().some((current) => store.heldMessages(current.id).some((message) => canRetry(current, message)));
  const sweepHeld = () => {
    if (disposed) return;
    const pending: Promise<void>[] = [];
    for (const current of store.all()) {
      if (current.archived || current.removed) continue;
      const targets = new Set<string>();
      for (const message of store.heldMessages(current.id)) if (canRetry(current, message)) targets.add(message.to.kind === "commander" ? current.id : message.to.memberId);
      for (const target of targets) pending.push(enqueueTarget(target, () => flushTarget(target)).catch(() => undefined));
    }
    void Promise.all(pending).catch(() => undefined);
  };
  const armHeldWatch = () => {
    if (disposed || heldTimer || !hasHeld()) return;
    heldTimer = setTimeout(() => {
      heldTimer = null;
      try { sweepHeld(); } catch { /* 다음 틱이 다시 읽는다. */ }
      try { armHeldWatch(); } catch { /* 다음 틱이 다시 읽는다. */ }
    }, WATCH_MS);
    heldTimer.unref?.();
  };
  let quietTimer: ReturnType<typeof setTimeout> | null = null;
  const quietTargets = (): boolean => store.all().some((current) => !current.archived && !current.done && !current.removed && current.missions.some((mission) => !mission.done && mission.member !== null && mission.assignmentTs != null));
  const sweepQuiet = async () => {
    if (disposed) return;
    const now = quietNow();
    for (const current of store.all()) {
      if (current.archived || current.done || current.removed) continue;
      const boardUpdatedAt = current.boardUpdatedAt ?? null;
      for (const mission of current.missions) {
        if (mission.done || mission.member === null || mission.assignmentTs == null) continue;
        const elapsed = quietElapsed({
          ready: missionReady(current.missions, mission), assigned: true, assignmentTs: mission.assignmentTs,
          boardUpdatedAt, reviewPending: current.awaitingReview,
          underway: objectiveUnderway(current),
        }, now);
        if (elapsed == null || elapsed < reportQuietMs) continue;
        const since = quietSince(mission.assignmentTs, boardUpdatedAt ?? mission.assignmentTs);
        if (store.reportWokenFor(current.id, mission.id) === since) continue;
        if (!expectsReport(current.stoppedAt, since)) continue;
        if (ctx.consoleControl?.observe(current.id)?.activity === "running") continue;
        const language: PromptLanguage = ctx.objectiveRecords.get(current.id)?.objectiveLanguage === "ko" ? "ko" : "en";
        const n = current.missions.findIndex((entry) => entry.id === mission.id) + 1;
        const fact = describeQuietMission(elapsed / 60_000, language);
        const notice = language === "ko" ? `목표 \`${current.id}\` 임무 ${n}: ${fact}.` : `Objective \`${current.id}\` mission ${n}: ${fact}.`;
        if (await send(current.id, notice, notice)) store.markReportWake(current.id, mission.id, since);
      }
    }
  };
  const armQuietWatch = () => {
    if (disposed || quietTimer || !quietTargets()) return;
    quietTimer = setTimeout(() => {
      quietTimer = null;
      void sweepQuiet().catch(() => undefined).finally(() => {
        if (!disposed) try { armQuietWatch(); } catch { /* 다음 틱이 다시 읽는다. */ }
      });
    }, WATCH_MS);
    quietTimer.unref?.();
  };

  /** 기동·소집 중이거나 지휘관이 일하는 중인 목표(Swarm과 항해는 일하는 구성원 포함)의 완료를 거절한다. */
  const assertCompletable = (id: string) => {
    assertIdle(id);
    if (working(id)) throw new ObjectiveStoreError("objective_busy");
    const current = store.find(id);
    if (runsWithoutMissions(current?.executionMode) && current!.members.some((member) => working(member.id))) {
      throw new ObjectiveStoreError("objective_busy");
    }
  };
  /** 진행 중 턴·백그라운드 작업·입력/권한 대기가 남아 있는 세션은 완료 회수에서 끊지 않는다. */
  const sessionProtected = (sessionId: string): boolean => {
    const observation = ctx.consoleControl?.observe(sessionId);
    if (!observation || observation.lifecycle === "dormant") return false;
    if (observation.activity === "running" || observation.activity === "background" || observation.activity === "awaiting") return true;
    return observation.attention?.kind === "input" || observation.attention?.kind === "permission";
  };
  /** 완료된 목표의 유휴 지휘관·구성원 채팅 프로세스만 즉시 회수한다. 보호 중인 세션은 건너뛰어 작업 종료 뒤 유휴 타이머가 회수하게 두고, markNextOpenFresh는 걸지 않는다. */
  const disposeCompletedChats = async (current: Objective): Promise<void> => {
    const ids = [...new Set([
      ...(ctx.objectiveRecords.get(current.id) ? [current.id] : []),
      ...current.members.filter((candidate) => !!ctx.objectiveRecords.get(candidate.id)).map((candidate) => candidate.id),
    ])];
    const ready = ids.filter((sessionId) => !sessionProtected(sessionId));
    // 보호 판정 직후 같은 동기 턴에서 유휴 전용 disposeChat을 시작해 검사~회수 사이 경합과 비관측 작업(셸 잡·예약 깨움 등) 절단을 막는다.
    await Promise.all(ready.map(async (sessionId) => {
      try { await ctx.consoleControl?.disposeChat?.(sessionId, { ifIdle: true }); } catch { /* 정리 실패는 무시 */ }
    }));
  };

  const commence = async (objectiveId: string, options?: LaunchOptions) => {
    const language = languageOf(options);
    let current = objective(objectiveId);
    if (current.done) throw new ObjectiveStoreError("objective_done");
    if (current.criteriaProposals.length) throw new ObjectiveStoreError("criteria_pending");
    const notice = await openCommander(objectiveId, options);
    // 따로 만든 Objective 도 지휘관이 될 수 있다.
    rememberLanguage(objectiveId, language);
    const direct = !current.planning && !current.commenced && !current.actionCounts?.plan && !current.actions?.some(action => action.kind === "plan");
    // 개시는 구상을 끝내고 구성원을 먼저 대기 기동·재개한다.
    if (current.planning) current = store.setPlanning(objectiveId, false);
    if (current.criteriaOpen) current = store.setCriteriaOpen(objectiveId, false);
    // 맡은 임무가 없는 구성원은 세우지 않는다 — 일 없이 떠 있는 세션을 만들지 않는다.
    const failed = (await muster(objectiveId, assignedMembers)).flatMap((member) => (member.state === "failed" ? [{ id: member.id, role: member.role, error: member.error ?? "launch_failed" }] : []));
    current = objective(objectiveId);
    // 새 지휘관은 보드를 처음부터 읽는다 — 앞서 쌓인 변경 기록은 뜻이 없다.
    const firstWake = neverStarted(objectiveId);
    if (firstWake) current = store.setEdited(objectiveId, null);
    await sendDirective(() =>
      send(objectiveId, startTurn(current, language, options?.context, options?.actor), humanWords(options?.context), true, authoredWords(options?.context, "start", options?.actor)));
    if (firstWake) announceStarted(objectiveId);
    // 개시가 닿은 목표는 「진행 중」에 서고, 누가 개시했는지 남는다. 행위자를 받지 않은 호출은 사람의 것이다.
    store.recordStage(objectiveId, "commenced", options?.actor ?? "human");
    clearStopped(objectiveId);
    // 알림이 닿았을 때만 지운다 — 못 닿았으면 다음 시작이 다시 말한다.
    return { objective: store.setEdited(objectiveId, null), objectiveId: objectiveId, failed, ...(notice ? { notice } : {}) };
  };

  const service: LaunchService = {
    describe: () => ({ available: !!ctx.consoleControl }),

    async create(input, options) {
      const { objectiveId, ...init } = input;
      newObjectiveMode(init);
      const id = objectiveId ?? randomUUID();
      if (store.recorded(id)) return objective(id);
      if (referenceNode(id)) throw new ObjectiveStoreError("objectiveRecord_id_taken");
      // 생성은 모델을 저장하지 않는다. 첫 구상·개시가 고른다. 지휘관의 뷰는 누가 만들든 채팅이다 —
      // 보드 동작이 구성원 채팅 입력창에 서므로 보기 선택은 없다.
      const actor = options?.actor ?? init.by;
      const byCommodore = !!actor && typeof actor === "object" && actor.kind === "commodore";
      if (byCommodore && actor.commodoreId !== input.commodoreId) throw new ObjectiveStoreError("other_commodore");
      const requested = typeof input.theaterId === "string" ? input.theaterId : "";
      const owned = ctx.ownedTheaterIds?.(input.commodoreId);
      const known = requested !== "" && (!owned || owned.includes(requested));
      const bound = known;
      // 없는 사령관은 극장 거절보다 앞선다. creation은 theaterId를 cwd에 쓰지 않는다.
      const location = (() => { try { return input.cwd ? { cwd: input.cwd } : ctx.resolveCreation(input.commodoreId, known ? requested : (owned?.[0] ?? "")); } catch (error) { return asStoreError(error); } })();
      if (requested !== "" && owned && !known && input.theaterIdSpecified === true) throw new ObjectiveStoreError("theater_not_owned");
      const cwd = input.cwd ?? location.cwd;
      // 배치하지 않은 목표도 기동은 theaterId가 있어야 한다. 빈 문자열은 기동 스키마가 거절해, 등록 Theater 없는 소유 디렉터리 개시가 막힌다.
      // 그 값은 목표 폴더의 해시다. 등록 id가 아니고 문서의 placementTheaterId로 쓰지 않는다.
      return store.adopt(id, { ...init, by: actor }, {
        commodoreId: input.commodoreId,
        theaterId: bound ? requested : ctx.paths.workspaceHash(cwd),
        ...(bound ? { theaterIdExplicit: true as const } : {}),
        cwd, title: input.title, createdAt: Date.now(),
        disableAutoMemory: true,
        sessionName: commanderSession(),
      });
    },

    completeWithFollowups: (objectiveId, selection, options) => orderedObjectiveRequest(objectiveId, async () => {
      const current = objective(objectiveId);
      const wasDone = !!current.done;
      if (!wasDone) assertCompletable(objectiveId);
      // 완료는 지휘관 Objective 을 보관하지 않는다 — 보관은 사람이 따로 한다.
      const completed = store.completeWithFollowups(objectiveId, {
        ...selection,
        launch: { language: languageOf(options) },
      }, options?.actor);
      if (!wasDone || completed.fresh) {
        forgetOutcome(objectiveId);
        await disposeCompletedChats(completed.objective);
      }
      service.resumeFollowups(objectiveId);
      return objective(objectiveId);
    }),

    adoptFollowups: (objectiveId, selection, options) => orderedObjectiveRequest(objectiveId, async () => {
      objective(objectiveId);
      store.followupAdopt(objectiveId, {
        ...selection,
        launch: { language: languageOf(options) },
      }, options?.actor);
      service.resumeFollowups(objectiveId);
      return objective(objectiveId);
    }),

    retryFollowup(objectiveId, batchId, candidateId) {
      store.followupRetry(objectiveId, batchId, candidateId);
      service.resumeFollowups(objectiveId);
      return objective(objectiveId);
    },

    followupTargetChanged(sessionId) {
      for (const current of store.all()) {
        if (current.followupBatches.some((batch) => batch.items.some((entry) => entry.objectiveId === sessionId))) store.refresh(current.id);
      }
    },

    resumeFollowups(objectiveId) {
      const objectives = objectiveId ? [store.find(objectiveId)].filter((entry): entry is Objective => !!entry) : store.all();
      for (const current of objectives) {
        for (const batch of current.followupBatches) {
          for (const entry of batch.items) if (entry.state === "creating") void runFollowup(current.id, batch.id, entry.candidateId);
        }
      }
    },

    releaseRoutingSession: discardRoutingSession,
    archive: (objectiveId) => orderedObjectiveRequest(objectiveId, async () => {
      if (pending.has(objectiveId) || pending.has(`${objectiveId}:muster`)) throw new ObjectiveStoreError("objective_busy");
      const current = objective(objectiveId);
      const config = store.pending(objectiveId);
      const existing = referenceNode(objectiveId);
      if (config && existing) {
        if (existing.commodoreId !== current.commodoreId || readObjectiveLaunch(existing).sessionName !== config.sessionName) throw new ObjectiveStoreError("objectiveRecord_id_taken");
      }
      // 옛 정리 데이터도 같은 보관함으로 무손실 이관한다.
      if (current.removed) await migrateRemoval(objectiveId);
      else if (!referenceNode(objectiveId)) {
        // 기동 전 목표도 휴면 지휘관으로 보관한다. 사람·도구 어느 경로든 복원할 수 있다.
        await archiveCommanderRecord(objectiveId);
        store.launched(objectiveId);
      } else {
        if (!ctx.objectiveRecords.archive) throw new ObjectiveStoreError("objectiveRecord_lifecycle_unavailable");
        await ctx.objectiveRecords.archive(objectiveId).catch(asStoreError);
      }
      store.refresh(objectiveId);
      service.followupTargetChanged(objectiveId);
      return { objective: objective(objectiveId), deleted: false };
    }),
    async remove(objectiveId) { return (await service.archive(objectiveId)).objective; },
    async migrateRemoved() {
      if (disposed) return;
      if (removalMigrationTimer) clearTimeout(removalMigrationTimer);
      removalMigrationTimer = null;
      let retry = false;
      for (const current of store.all()) {
        if (!current.removed) continue;
        try { await orderedObjectiveRequest(current.id, () => migrateRemoval(current.id)); }
        catch (error) { retry = true; console.warn(`[objectives] archive migration failed for ${current.id}: ${error instanceof Error ? error.message : "unexpected_failure"}`); }
      }
      if (retry && !disposed) {
        removalMigrationTimer = setTimeout(() => { removalMigrationTimer = null; void service.migrateRemoved(); }, 60_000);
        removalMigrationTimer.unref?.();
      }
    },
    restore: (objectiveId) => orderedObjectiveRequest(objectiveId, async () => {
      if (objective(objectiveId).removed) await migrateRemoval(objectiveId);
      if (!objective(objectiveId).archived) throw new ObjectiveStoreError("not_archived");
      await accessObjective(objectiveId);
      store.refresh(objectiveId);
      service.followupTargetChanged(objectiveId);
      return objective(objectiveId);
    }),

    complete: (objectiveId, options) => orderedObjectiveRequest(objectiveId, async () => {
      const current = objective(objectiveId);
      const wasDone = !!current.done;
      if (!wasDone) assertCompletable(objectiveId);
      // 완료는 지휘관 Objective 을 보관하지 않는다 — 사람·사령관 완료 모두 제자리에 남고, 보관은 사람이 따로 한다.
      const completed = store.complete(objectiveId, options?.actor);
      forgetOutcome(objectiveId);
      if (!wasDone) await disposeCompletedChats(completed);
      return objective(objectiveId);
    }),

    reopen: (objectiveId, options) => orderedObjectiveRequest(objectiveId, async () => {
      const current = objective(objectiveId);
      store.reopen(objectiveId, current.done ? lifecycleIntent(objectiveId) : undefined, options?.actor);
      await applyObjectiveIntent(objectiveId);
      armHeldWatch();
      return objective(objectiveId);
    }),

    extend: (objectiveId, context, options) => orderedObjectiveRequest(objectiveId, async () => {
      const current = objective(objectiveId);
      if (current.executionMode === "swarm") throw new ObjectiveStoreError("swarm_no_extend", undefined, { hint: `${current.done ? "Reopen first, then" : "Use"} steer or promote with Voyage criteria.` });
      if (current.executionMode === "voyage") {
        const actor = options?.actor;
        // 항해의 연장은 기준을 더하는 일이라 사령관이 한다. 기준 없는 화면의 연장은 받지 않는다.
        if (!options?.criteria?.length || !actor || actor === "human" || actor === "commander") throw new ObjectiveStoreError("voyage_no_extend", undefined, { hint: "Extend a Voyage with new criteria." });
        checkedVoyageCriteria(options.criteria);
        if (!current.done && !current.awaitingReview) throw new ObjectiveStoreError("not_in_review", undefined, { hint: "Use criteria_edit to add criteria." });
        // 다시 연 뒤에 거절하면 끝난 목표가 연장 없이 열린 채 남는다.
        if (current.criteria.length + options.criteria.length > MAX_CRITERIA) throw new ObjectiveStoreError("too_many_criteria", undefined, { limit: MAX_CRITERIA, hint: "Start a new objective." });
        if (current.done) {
          store.reopen(objectiveId, lifecycleIntent(objectiveId), actor);
          await applyObjectiveIntent(objectiveId);
        }
        await accessObjective(objectiveId);
        const extended = store.voyageExtend(objectiveId, options.criteria, context, actor);
        return { objectiveId, ...await tellCriteria(extended, addedLines(extended, extended.criteria.slice(-options.criteria.length), context), criteriaChangedTurn, options) };
      }
      if (service.busy(objectiveId)) throw new ObjectiveStoreError("objective_busy");
      const intent = current.done ? lifecycleIntent(objectiveId) : undefined;
      return claim(objectiveId, async () => {
        store.extend(objectiveId, context, intent, options?.actor, options?.direct);
        await applyObjectiveIntent(objectiveId);
        return options?.direct ? commence(objectiveId, { actor: options.actor, language: options.language }) : requestPlan(objectiveId, options, false);
      }, options?.direct ? "start" : "plan");
    }),

    promote: (objectiveId, options) => orderedObjectiveRequest(objectiveId, async () => {
      const current = objective(objectiveId);
      if (current.executionMode !== "swarm") throw new ObjectiveStoreError("not_swarm");
      if (current.done) throw new ObjectiveStoreError("objective_done");
      if (current.archived || current.removed) throw new ObjectiveStoreError("objective_archived");
      checkedVoyageCriteria(options?.criteria);
      assertIdle(objectiveId);
      const actor = options?.actor === "commander" ? "human" : options?.actor ?? "human";
      const language = languageOf(options);
      // 도구 서버·세션·구성원이 그대로라 일하는 중에도 끊지 않는다. 도는 턴에는 스티어링으로 들어간다.
      if (!current.commenced) {
        store.promote(objectiveId, actor, options!.criteria!, options?.context);
        const { failed: _failed, ...started } = await claim(objectiveId, () => commence(objectiveId, options), "start");
        return started;
      }
      await accessObjective(objectiveId);
      const promoted = store.promote(objectiveId, actor, options!.criteria!, options?.context);
      rememberLanguage(objectiveId, language);
      const delivered = await deliverBoardTurn(promoted, promotedTurn(promoted, language, options?.context), options?.context, options);
      return { objective: store.setEdited(objectiveId, null), objectiveId, ...delivered };
    }),

    criteriaReturn: (objectiveId, returns, options) => orderedObjectiveRequest(objectiveId, async () => {
      const actor = options?.actor === undefined || options.actor === "commander" ? "human" : options.actor;
      await accessObjective(objectiveId);
      const returned = store.criteriaReturn(objectiveId, returns, actor);
      const lines = returned.criteria.flatMap((criterion, index) => {
        const entry = returns.find(({ criterionId }) => criterionId === criterion.id);
        return entry ? [`${index + 1}. ${criterion.text}: ${entry.reason.trim()}`] : [];
      });
      return tellCriteria(returned, lines.join("\n"), returnedTurn, options);
    }),

    criteriaChange: (objectiveId, change, options) => orderedObjectiveRequest(objectiveId, async () => {
      const actor = options?.actor === undefined || options.actor === "commander" ? "human" : options.actor;
      const before = objective(objectiveId);
      if (before.commenced) await accessObjective(objectiveId);
      const changed = store.criteriaChange(objectiveId, change, actor);
      const old = new Map(before.criteria.map((criterion) => [criterion.id, criterion]));
      const removed = before.criteria.filter((criterion) => !changed.criteria.some(({ id }) => id === criterion.id));
      const moved = changed.criteria.filter((criterion) => old.has(criterion.id) && (old.get(criterion.id)!.text !== criterion.text || !isDeepStrictEqual(old.get(criterion.id)!.evidence, criterion.evidence)));
      const added = changed.criteria.filter((criterion) => !old.has(criterion.id));
      if (!removed.length && !moved.length && !added.length) return { objective: changed, delivered: false };
      const lines = [...removed.map((criterion) => `- ${criterion.text}`), ...criteriaLines(changed, moved, "~"), ...criteriaLines(changed, added, "+"), change.reason.trim()].join("\n");
      // 시작 전이면 첫 턴이 보드를 읽고, 남은 기준이 모두 봉인돼 있으면 지휘관이 할 일이 없다. 그때는 사령관이 바로 판정한다.
      if (!changed.commenced || changed.awaitingReview) return { objective: changed, delivered: false };
      return tellCriteria(changed, lines, criteriaChangedTurn, options);
    }),

    async resumeInProgress() {
      for (const current of store.all()) {
        if (disposed || !resumable(current)) continue;
        try {
          await orderedObjectiveRequest(current.id, async () => {
            // 기다리는 동안 사람이 멈췄거나 끝냈으면 잇지 않는다.
            const latest = objective(current.id);
            if (!canRestart(latest.id)) return;
            await accessObjective(latest.id);
            await settleTurn(latest.id, latest.id);
            if (!canRestart(latest.id)) return;
            const fresh = !ctx.consoleControl?.handlesOpeningNotice && ctx.consoleControl?.isNextOpenFresh?.(latest.id) === true;
            const lang = ctx.objectiveRecords.get(latest.id)?.objectiveLanguage === "ko" ? "ko" : "en";
            const memberMissionsNotice = fresh ? interruptedMemberMissionsNotice(latest, (id) => ctx.consoleControl?.isNextOpenFresh?.(id) ?? false, lang) : "";
            await requestSend(latest.id, restartTurn(latest, lang, { fresh, memberMissionsNotice }), "", undefined, () => canRestart(latest.id));
          });
        } catch (error) { if (failureCode(error) !== "delivery_superseded") resumeFailed(current, error); }
      }
    },

    takeResumeFailures(commodoreId) {
      const taken: { objectiveId: string; title: string; error: string }[] = [];
      for (const [objectiveId, failure] of resumeFailures) {
        if (failure.commodoreId !== commodoreId) continue;
        resumeFailures.delete(objectiveId);
        taken.push({ objectiveId, title: failure.title, error: failure.error });
      }
      return taken;
    },

    subscribeResumeFailures(listener) {
      resumeFailureListeners.add(listener);
      return () => { resumeFailureListeners.delete(listener); };
    },

    async resumeObjectiveIntents() {
      for (const current of store.all()) {
        const intent = store.lifecycleIntent(current.id);
        if (!intent) continue;
        try { await orderedObjectiveRequest(current.id, async () => {
          await applyObjectiveIntent(current.id);
          if (intent.extensionContext !== undefined) {
            if (intent.direct) await service.startCommander(current.id, { actor: intent.by });
            else await claim(current.id, () => requestPlan(current.id, { actor: intent.by }, false), "plan");
          }
        }); }
        catch (error) { console.warn(`[objectives] Objective request remains pending: ${error instanceof Error ? error.message : "unexpected_failure"}`); }
      }
    },

    rename: (objectiveId, title) => orderedObjectiveRequest(objectiveId, async () => {
      editableObjective(objectiveId);
      if (store.pending(objectiveId)) return store.patchPending(objectiveId, { title });
      await accessObjective(objectiveId);
      editableObjective(objectiveId);
      patchObjective(objectiveId, { title });
      return objective(objectiveId);
    }),

    setPreset: (objectiveId, preset) => orderedObjectiveRequest(objectiveId, async () => {
      editableObjective(objectiveId);
      const node = referenceNode(objectiveId);
      // 세션이 없는 목표는 모델을 고치지 못한다. 첫 모델은 구상·개시가 고른다.
      if (!node && store.pending(objectiveId)) throw new ObjectiveStoreError("not_started");
      // 보관이 만든 휴면 메타데이터는 세션이 있어도 아직 첫 기동 전이다. 모델을 고를 수 있다.
      if (!node) throw new ObjectiveStoreError("unknown_objective");
      // 기동·구상 요청이 진행 중일 때만 거절한다. 턴이 도는 동안에는 구성원과 같은 예약 경로로 다음 턴에 적용한다.
      if (pending.has(objectiveId)) throw new ObjectiveStoreError("objective_busy");
      await accessObjective(objectiveId);
      editableObjective(objectiveId);
      const active = ctx.objectiveRecords.get(objectiveId);
      if (!active) throw new ObjectiveStoreError("unknown_objective");
      if (pending.has(objectiveId)) throw new ObjectiveStoreError("objective_busy");
      assertSwitchable(active);
      const session = readObjectiveLaunch(active);
      const host = hostCoordinates(objectiveId);
      const model = canonicalModelId(preset.model ?? host?.model ?? session.model ?? COMMANDER_PRESET.model);
      const effort = preset.effort === undefined ? (host?.effort ?? session.effort ?? undefined) : (preset.effort || undefined);
      const goal: { readonly model: string; readonly effort?: string } = { model, ...(effort ? { effort } : {}) };
      const observation = ctx.consoleControl?.observe(objectiveId);
      // started 플래그보다 live 관측을 먼저 본다 — 첫 턴 capture 전(hasSession + started=false)에도 실제 턴이 돌 수 있다.
      if (observation?.lifecycle === "live") {
        if (!ctx.consoleControl?.setCoordinates) throw new ObjectiveStoreError("capability_unavailable");
        await reserve(objectiveId, objectiveId, { mode: "model", ...goal });
        return objective(objectiveId);
      }
      if (!session.started) {
        const apply = ctx.consoleControl?.setUnstartedPreset;
        if (!apply) throw new ObjectiveStoreError("capability_unavailable");
        let target = goal;
        let result = await apply(objectiveId, { model: target.model, effort: target.effort ?? null });
        if (!result.ok && result.error === "invalid_effort" && target.effort) {
          target = { model: target.model };
          result = await apply(objectiveId, { model: target.model, effort: null });
        }
        if (!result.ok) throw coordinatesError(result);
        unwatchTarget(objectiveId);
        store.commanderLaunchState(objectiveId, { next: null });
        store.refresh(objectiveId);
        return objective(objectiveId);
      }
      patchSessionPreset(objectiveId, goal);
      unwatchTarget(objectiveId);
      store.commanderLaunchState(objectiveId, { next: null });
      store.refresh(objectiveId);
      return objective(objectiveId);
    }),

    commanderNextCancel: (objectiveId) => orderedObjectiveRequest(objectiveId, async () => {
      editableObjective(objectiveId);
      const next = store.storedCommanderNext(objectiveId);
      if (!next) return objective(objectiveId);
      return cancelNext(objectiveId, objectiveId, next);
    }),

    startCommander: (objectiveId, options) => claim(objectiveId, () => commence(objectiveId, options), "start"),

    resumeReservations(sessionId) {
      const scope = sessionId === undefined ? store.all() : [store.find(sessionId) ?? store.findMember(sessionId)?.objective].filter((entry): entry is Objective => !!entry);
      for (const current of scope) {
        if (current.archived) continue;
        resumeTargetReservation(current.id, current.id);
        for (const member of current.members) resumeTargetReservation(current.id, member.id);
      }
    },

    memberNextCancel: (objectiveId, memberId) => orderedObjectiveRequest(objectiveId, async () => {
      editableObjective(objectiveId);
      const record = store.storedMember(objectiveId, memberId);
      if (!record) throw new ObjectiveStoreError("unknown_member");
      if (!record.next) return objective(objectiveId);
      return cancelNext(objectiveId, memberId, record.next);
    }),

    requestPlan: (objectiveId, options) => claim(objectiveId, () => requestPlan(objectiveId, options), "plan"),

    missionPatched: (objectiveId, missionId, patch) => store.missionPatch(objectiveId, missionId, patch),
    missionAdded: (objectiveId, input, options) => store.missionAdd(objectiveId, input, { unplaced: options?.by !== undefined && options.by !== "commander", ...(options?.by ? { by: options.by } : {}) }),
    planApplied: (objectiveId, plan) => store.plan(objectiveId, plan),

    muster,
    memberPatched: (objectiveId, memberId, patch) => orderedObjectiveRequest(objectiveId, async () => {
      const current = editableObjective(objectiveId);
      const member = current.members.find((member) => member.id === memberId);
      if (!member) throw new ObjectiveStoreError("unknown_member");
      const before = store.storedMember(objectiveId, memberId)!;
      // 같은 실행값·예약을 확정한 사람은 세션을 깨우거나 예약을 다시 걸지 않는다. 미기동 구성원은 저장 선택만 비교한다.
      const reaffirmed = patch.launch !== undefined && matchingSelection(current, memberId, patch.launch, before);
      if (patch.launch !== undefined && !reaffirmed && referenceNode(member.id)) await accessObjective(member.id);
      const latest = editableObjective(objectiveId);
      const keepSelection = reaffirmed && sameLaunch(before.launch, patch.launch);
      let next = store.memberPatch(objectiveId, memberId, keepSelection ? { ...patch, launch: before.launch ?? null } : patch);
      if (reaffirmed && reaffirmed.syncNext) {
        store.memberLaunchState(objectiveId, memberId, { next: reaffirmed.syncNext });
        watch(objectiveId, memberId);
        next = objective(objectiveId);
      } else if (reaffirmed && !reaffirmed.preserveNext) {
        store.memberLaunchState(objectiveId, memberId, { next: null });
        next = objective(objectiveId);
      }
      if (patch.launch !== undefined && !reaffirmed && ctx.objectiveRecords.get(memberId)) {
        // 호스트가 바꾸지 못한 선택은 남기지 않는다 — 고른 값과 실행값이 갈린 채 행이 서면 사람은 바뀐 줄 안다.
        // 저장값과 같은 정준 좌표로 세션을 바꾼다 — bare 별칭이 그대로 세션에 실리면 200k 좌표로 실행된다.
        const selection = patch.launch && patch.launch.mode === "model" ? { ...patch.launch, model: canonicalModelId(patch.launch.model) } : patch.launch;
        try { await reserve(latest.id, memberId, selection, before); }
        catch (error) { store.memberLaunchState(objectiveId, memberId, { launch: before.launch ?? null, launchBy: before.launchBy ?? "human" }); throw error; }
        next = objective(objectiveId);
      }
      return next;
    }),

    memberRemoved: (objectiveId, memberId) => orderedObjectiveRequest(objectiveId, async () => {
      const current = editableObjective(objectiveId);
      if (!current.members.some((member) => member.id === memberId)) throw new ObjectiveStoreError("unknown_member");
      if (!store.pending(objectiveId)) await accessObjective(objectiveId);
      editableObjective(objectiveId);
      if (ctx.objectiveRecords.get(memberId)) {
        if (!ctx.objectiveRecords.deleteChild) throw new ObjectiveStoreError("capability_unavailable");
        if (!ctx.objectiveRecords.deleteChild(memberId)) throw new ObjectiveStoreError("child_delete_failed");
      }
      const result = store.memberRemove(objectiveId, memberId);
      unwatchTarget(memberId);
      forgetOutcome(memberId);
      return { objective: result.objective, missionIds: result.missionIds };
    }),

    busy: (objectiveId) => working(objective(objectiveId).id),

    async notifyMemberAdded(objectiveId, memberId) {
      // 편성은 이미 저장됐다. 중단·검토·사람의 판단을 앞서지 않고 실패해도 추가를 다시 시키지 않는다.
      const eligible = () => {
        const board = store.find(objectiveId);
        return !!board && canAutoContinue(board) && board.members.some(({ id }) => id === memberId);
      };
      try {
        if (!eligible()) return "deferred";
        const { role, brief } = objective(objectiveId).members.find(({ id }) => id === memberId)!;
        const notice = ctx.objectiveRecords.get(objectiveId)?.objectiveLanguage === "ko"
          ? "사령관이 구성원을 추가했습니다. objective_read로 확인하고 맡길 일과 맥락을 member_message로 보내면 시작합니다."
          : "The Commodore added a member. Check objective_read. Send their first task and context via member_message to start them.";
        const text = notice + "\n" + JSON.stringify({ id: memberId, role, brief });
        await requestSend(objectiveId, text, text, undefined, eligible);
        return "sent";
      } catch { return "failed"; }
    },

    notifyDecisions: (objectiveId) => {
      const notice = decisionUpdateNotice();
      return send(objectiveId, notice, notice);
    },

    async steer(objectiveId, options) {
      let current = objective(objectiveId);
      if (current.done) throw new ObjectiveStoreError("objective_done");
      if (current.criteriaProposals.length) throw new ObjectiveStoreError("criteria_pending");
      await accessObjective(objectiveId);
      // 접근을 기다리는 동안 제안이 서거나 목표가 끝났으면, 그 전 스냅샷으로 창을 열거나 닫지 않는다.
      current = editableObjective(objectiveId);
      if (current.criteriaProposals.length) throw new ObjectiveStoreError("criteria_pending");
      const reportedEditAt = current.edited?.at ?? null;
      // 통지(send)와 달리 실패를 삼키지 않는다 — 지휘관이 받지 못했는데 띠가 「중단」으로 돌아가면 사람은 전해진 줄 안다.
      // 제안 창은 전달된 뒤에만 연다. 실패하면 열지 않고, 구상(planning)으로도 바꾸지 않는다.
      const authored = authoredWords(options?.context, "steer", options?.actor);
      await control().request({ kind: "send", objectiveId: objectiveId, text: withOpenUIFeedback(objectiveId, steerTurn(current, languageOf(options), options?.context, options?.actor)), display: humanWords(options?.context), displayFormat: "markdown", ...(authored ? { humanInput: authored } : {}) }).catch(asStoreError);
      touchLive(objectiveId);
      // 대기 중에 생긴 편집·제안은 옛 스냅샷으로 되돌리지 않는다. 알린 편집만 지운다.
      const delivered = store.find(objectiveId);
      clearStopped(objectiveId);
      if ((delivered?.edited?.at ?? null) === reportedEditAt) store.setEdited(objectiveId, null);
      if (delivered && !delivered.done && !delivered.criteriaOpen && !runsWithoutMissions(delivered.executionMode)) store.setCriteriaOpen(objectiveId, true);
      // 지휘관이 다시 일하므로 앞선 충족 판단(곧 검토 대기)도 거둔다. 멈춘 뒤라면 보고 기대도 되살아난다.
      return store.clearMet(objectiveId, options?.actor ?? "human", options?.context);
    },

    message: (objectiveId, memberId, text, options, attachmentIds) => orderedObjectiveRequest(objectiveId, async () => {
      if (options?.contextReferences?.length) await checkComputerReference(options);
      // 개시·구상이 지휘관을 띄우거나 구성원을 모으는 중이다 — 그 사이의 말은 어느 세션에 닿을지 정해지지 않았다.
      if (pending.has(objectiveId) || mustering(objectiveId)) throw new ObjectiveStoreError("objective_busy");
      // 완료한 목표에도 지휘관과는 이야기할 수 있다 — 완료·확장 회차·보드는 그대로 둔다. 구성원은 임무를 닫았으므로 받지 않는다.
      const messageable = (): Objective => (memberId === null ? objective(objectiveId) : editableObjective(objectiveId));
      // 옛 정리(removed) 레코드는 「복원」처럼 먼저 보관으로 옮긴다.
      if (memberId === null && objective(objectiveId).done && objective(objectiveId).removed) await migrateRemoval(objectiveId);
      const current = messageable();
      const member = memberId === null ? null : current.members.find((candidate) => candidate.id === memberId);
      if (member === undefined) throw new ObjectiveStoreError("unknown_member");
      const target = member ? member.id : current.id;
      if (!referenceNode(target)) throw new ObjectiveStoreError("unknown_objectiveRecord");
      const validatedRefs = resolveContextReferences(current.commodoreId, options?.contextReferences);
      const deliveredText = applyContextReferences(text, validatedRefs);
      // 보관된 완료 목표의 지휘관은 「복원」처럼 휴면으로 되살린 뒤 전한다 — 완료는 남는다.
      const wasArchived = current.archived;
      await accessObjective(target);
      if (wasArchived) { store.refresh(objectiveId); service.followupTargetChanged(objectiveId); }
      messageable();
      // 스티어링처럼 거절을 삼키지 않는다 — 닿지 않았는데 띠가 「보냈다」고 말하면 사람은 전해진 줄 안다.
      const humanInput = (options?.actor ?? "human") === "human" ? { id: randomUUID(), ...(member ? { targetObjectiveId: member.id } : {}) } : undefined;
      const clientSendId = humanInput ? options?.clientSendId : undefined;
      const attached = humanInput && attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : {};
      await control().request({ kind: "send", objectiveId: target, text: member ? deliveredText : withOpenUIFeedback(target, deliveredText), display: text.trim(), displayFormat: humanInput ? "text" : "markdown", ...(humanInput ? { humanInput } : {}), ...(clientSendId ? { clientSendId } : {}), ...attached }).catch(asStoreError);
      if (member) { store.acknowledgeMemberFailure(member.id); store.refresh(objectiveId); }
      // 보드를 거친 말 — 사람이면 그 구성원의 다음 턴은 사람에게 답하는 턴이고, 지휘관·사령관이면 그 구성원에게 일을 맡긴 발주다(본문은 남기지 않는다).
      if (member) {
        const actor = options?.actor ?? "human";
        if (actor === "human") personPrompts.add(member.id);
        else if ((store.memberDispatch(member.id)?.at ?? -1) < quietNow()) store.recordDispatch(member.id, quietNow());
      }
      // 멈춤 표시는 보고 기대의 축이다 — 완료한 목표는 보고를 기다리지 않으므로 그 레코드를 고치지 않는다.
      if (!store.find(objectiveId)?.done) clearStopped(objectiveId);
      touchLive(target);
      let notified: boolean | null = null;
      if (member) {
        const notice = memberMessageTurn(current, member.role, text, languageOf(options), options?.actor, attached.attachmentIds?.length ?? 0);
        notified = await accessObjective(current.id).then(() => send(current.id, notice, notice, false, humanInput ? { ...humanInput, copy: true } : undefined, clientSendId), () => false);
      }
      return { objective: objective(objectiveId), notified, ...(humanInput ? { humanId: humanInput.id } : {}) };
    }),

    relay: async (fromSessionId, to, rawText, options) => {
      const owned = store.find(fromSessionId) ?? store.findMember(fromSessionId)?.objective ?? null;
      if (!owned) throw new ObjectiveStoreError("not_participant");
      // 목표 잠금은 확인과 저장까지만 쥔다. 새 구성원 세션은 몇 분씩 걸려 열릴 수 있어, 전달까지 쥐면 같은 목표의 다른 메시지가 모두 막힌다.
      const { messageId, target, attempt } = await orderedObjectiveRequest(owned.id, async () => {
        const text = rawText.trim();
        if (!text || text.length > 16_000) throw new ObjectiveStoreError("invalid_request");
        const current = store.find(owned.id);
        if (!current) throw new ObjectiveStoreError("unknown_objective");
        const fromMember = current.members.find((member) => member.id === fromSessionId);
        const from: ObjectiveMessageParty = fromMember ? { kind: "member", memberId: fromMember.id } : fromSessionId === current.id ? { kind: "commander" } : (() => { throw new ObjectiveStoreError("not_participant"); })();
        let target: ObjectiveMessageParty;
        let targetId: string;
        if (to === "commander") { target = { kind: "commander" }; targetId = current.id; }
        else {
          if (from.kind === "member") throw new ObjectiveStoreError("forbidden_target");
          const byId = current.members.find((member) => member.id === to);
          const byRole = current.members.filter((member) => member.role === to);
          const member = byId ?? (byRole.length === 1 ? byRole[0] : undefined);
          if (byRole.length > 1 && !byId) throw new ObjectiveStoreError("ambiguous_member");
          if (!member) throw new ObjectiveStoreError("unknown_member");
          target = { kind: "member", memberId: member.id };
          targetId = member.id;
        }
        if (sameParty(from, target)) throw new ObjectiveStoreError("self_target");
        if (current.done && target.kind === "member") throw new ObjectiveStoreError("objective_done");
        if (current.removed) throw new ObjectiveStoreError("objective_removed");
        if (options?.replyTo && !store.messages(current.id).some((entry) => entry.messageId === options.replyTo)) throw new ObjectiveStoreError("unknown_message");
        const at = quietNow();
        const messageId = randomUUID();
        store.appendMessage(current.id, {
          messageId, at, from, to: target, text,
          ...(options?.replyTo ? { replyTo: options.replyTo } : {}),
          delivery: "held",
        });
        if (target.kind === "member") store.recordDispatch(target.memberId, at);
        if (from.kind === "member") store.setMemberDelivered(from.memberId, at);
        // 줄은 잠금 안에서 서고, 기다리는 일은 잠금 밖에서 한다. 그래야 저장한 순서가 곧 전달 순서다.
        return { messageId, target, attempt: enqueueTarget(targetId, () => flushTarget(targetId, messageId)) };
      });
      try { await attempt; }
      catch (error) { if (!holdableDelivery(error)) throw error; }
      const delivery = store.messages(owned.id).find((entry) => entry.messageId === messageId)?.delivery ?? "held";
      if (delivery === "held") armHeldWatch();
      return { messageId, to: target.kind === "commander" ? "commander" : target.memberId, delivery };
    },

    broadcast: (objectiveId, text, options) => orderedObjectiveRequest(objectiveId, async () => {
      if (options?.contextReferences?.length) await checkComputerReference(options);
      const clientSendId = options?.actor === "human" ? options.clientSendId : undefined;
      if (pending.has(objectiveId) || mustering(objectiveId)) throw new ObjectiveStoreError("objective_busy");
      const current = editableObjective(objectiveId);
      const validatedRefs = resolveContextReferences(current.commodoreId, options?.contextReferences);
      const deliveredText = applyContextReferences(text, validatedRefs);
      const ids = [current.id, ...current.members.map((member) => member.id)];
      const humanId = randomUUID();
      const targets = await Promise.all(ids.map(async (targetId): Promise<GroupWriteResult["targets"][number]> => {
        if (!ctx.objectiveRecords.get(targetId)) return { targetId, outcome: "skipped", reason: "unknown_objectiveRecord" };
        if (ctx.consoleControl?.observe(targetId)?.lifecycle !== "live") return { targetId, outcome: "skipped", reason: "session_not_live" };
        try {
          // 호스트도 live-only를 검사한다. 스냅샷 뒤 휴면이 된 대상을 send가 자동 재개해서는 안 된다.
          await control().request({ kind: "send", objectiveId: targetId, text: deliveredText, display: text.trim(), displayFormat: "text", liveOnly: true, humanInput: { id: humanId, ...(targetId !== current.id ? { copy: true } : {}) }, ...(clientSendId ? { clientSendId } : {}) });
          if (targetId !== current.id) { personPrompts.add(targetId); store.acknowledgeMemberFailure(targetId); }
          touchLive(targetId);
          return { targetId, outcome: "sent" };
        } catch (error) {
          const raw = error instanceof Error ? error.message : "delivery_failed";
          const reason = /^[a-z_]{1,64}$/.test(raw) ? raw : "delivery_failed";
          return { targetId, outcome: reason === "session_not_live" ? "skipped" : "failed", reason };
        }
      }));
      if (!targets.some((target) => target.outcome === "sent")) return { targets };
      clearStopped(objectiveId);
      return { targets, humanId };
    }),

    async stop(objectiveId) {
      let current = objective(objectiveId);
      stopping.add(objectiveId);
      try {
        if (current.planning) current = store.setPlanning(objectiveId, false);
        if (current.criteriaOpen) current = store.setCriteriaOpen(objectiveId, false);
        const ids = [current.id, ...current.members.filter((candidate) => !!ctx.objectiveRecords.get(candidate.id)).map((candidate) => candidate.id)];
        // 대상마다 따로, 동시에 보낸다 — 한 대상의 느린 확인이 나머지를 늦추거나 요청 시한 뒤로 밀지 않게 한다.
        const targets = await Promise.all(ids.map(async (sessionId): Promise<StopTarget> => {
          if (!stoppable(sessionId)) return { objectiveId: sessionId, outcome: "skipped", reason: "not_working" };
          // background 는 진행 중인 턴 없이 작업만 남은 상태다 — 중단은 턴만 끊으므로 보내지 않는다.
          if (ctx.consoleControl?.observe(sessionId)?.activity === "background") return { objectiveId: sessionId, outcome: "skipped", reason: "not_in_turn" };
          // 아래에서 대화를 접을 때까지 줄 선 말을 붙든다. 놓으면 다른 대상을 기다리는 사이 멈춘 목표가 새 턴을 연다.
          try { await control().request({ kind: "interrupt", objectiveId: sessionId, closing: true }); return { objectiveId: sessionId, outcome: "interrupted" }; }
          catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(`[objectives] Could not interrupt Objective ${sessionId} of objective ${objectiveId}: ${reason}`);
            return { objectiveId: sessionId, outcome: "failed", reason };
          }
        }));
        for (const sessionId of ids) {
          try { await ctx.consoleControl?.disposeChat?.(sessionId, { clearResume: true }); } catch { /* 정리 실패는 무시 */ }
          ctx.consoleControl?.markNextOpenFresh?.(sessionId);
        }
        // 멈춘 사실을 보드에 남긴다 — 재시작 뒤에도 그 뒤로는 보고를 기대하지 않는다(signals.ts expectsReport). 보고 경보는 개시된 목표에만
        // 걸리므로 개시 전 목표에는 남기지 않는다(기록 없는 목표에 레코드를 만들지 않는다).
        if (current.commenced) current = store.setStopped(objectiveId, true);
        return { objective: current, interrupted: targets.filter((target) => target.outcome === "interrupted").length, targets };
      } finally { stopping.delete(objectiveId); }
    },

    async compact(objectiveId) {
      editableObjective(objectiveId);
      if (!store.pending(objectiveId)) await accessObjective(objectiveId);
      const current = editableObjective(objectiveId);
      // 보낼 곳 — 지휘관과, Objective 이 아직 있는 구성원. objectiveId 가 없거나 Objective 이 사라진 구성원은 제외로 센다.
      const memberIds = current.members.filter((candidate) => !!referenceNode(candidate.id)).map((candidate) => candidate.id);
      const live = [...new Set([current.id, ...memberIds])].filter((sessionId) => sessionId === current.id || !!referenceNode(sessionId));
      const excluded = current.members.length - live.filter((sessionId) => sessionId !== current.id).length;
      // 상태로 거르지 않는다 — 큐잉·즉시 실행·휴면 깨움·거절은 호스트 전달 경로가 정한다. 깨움은 보내기 전에 휴면이었던 곳만 센다.
      const targets = await Promise.all(live.map(async (sessionId): Promise<CompactTarget> => {
        try {
          await accessObjective(sessionId);
          editableObjective(objectiveId);
          const dormant = ctx.consoleControl?.observe(sessionId)?.lifecycle === "dormant";
          await control().request({ kind: "send", objectiveId: sessionId, text: "/compact" });
          touchLive(sessionId);
          return { objectiveId: sessionId, outcome: "requested", woken: dormant };
        }
        catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          console.warn(`[objectives] Could not send /compact to Objective ${sessionId} of objective ${objectiveId}: ${reason}`);
          return { objectiveId: sessionId, outcome: "rejected", woken: false, reason };
        }
      }));
      const requested = targets.filter((target) => target.outcome === "requested");
      return { objective: current, requested: requested.length, woken: requested.filter((target) => target.woken).length, rejected: targets.length - requested.length, excluded: Math.max(0, excluded), targets };
    },

    objectiveRecordDeleted(sessionId) {
      // 부모의 sessions는 코어 삭제와 함께 원자적으로 사라진다. 그 구성원(또는 목표 전체)의 예약 감시만 놓는다.
      unwatchObjective(sessionId);
      forgetOutcome(sessionId);
    },

    objectiveRecordPurged(sessionId) {
      unwatchObjective(sessionId);
      forgetOutcome(sessionId);
      store.forget(sessionId);
    },

    watchLiveOutcomes() { scanLiveOutcomes(); },
    deliverConsultations,
    watchReportQuiet() { armQuietWatch(); },
    observeBoard,
    async notifyCommanderRest(objectiveId) {
      const current = store.find(objectiveId);
      const facts = current && !current.done ? commanderRestFacts(current, observeBoard) : null;
      if (!current || !facts) return false;
      const language: PromptLanguage = ctx.objectiveRecords.get(objectiveId)?.objectiveLanguage === "ko" ? "ko" : "en";
      const notice = commanderRestTurn(current, facts, language);
      return send(objectiveId, notice, notice);
    },

    objectiveRecordChanged(sessionId) {
      const current = store.find(sessionId) ?? store.findMember(sessionId)?.objective;
      if (!current) return;
      // 경계에서 적용됐거나, 실패 뒤 사람이 채팅에서 그 모델로 직접 바꿨으면 예약이 이뤄진 것이라 거둔다.
      // 실행값이 예약과 다르면 실패 표시를 그대로 둔다.
      const next = storedNextOf(current.id, sessionId);
      const host = next?.held === "host" ? hostCoordinates(sessionId) : null;
      if (host && heldNextOutcome(next!, host) === "applied") {
        unwatchTarget(sessionId);
        writeNextOf(current.id, sessionId, null);
      }
      store.refresh(current.id);
      touchLive(sessionId);
    },

    markNextOpenFresh: (sessionId: string) => {
      ctx.consoleControl?.markNextOpenFresh?.(sessionId);
    },

    dispose: () => {
      for (const timer of announceTimers) clearTimeout(timer);
      announceTimers.clear();
      disposed = true;
      for (const request of routingRequests) request.controller.abort();
      if (removalMigrationTimer) clearTimeout(removalMigrationTimer);
      removalMigrationTimer = null;
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = null;
      watched.clear();
      if (outcomeTimer) clearTimeout(outcomeTimer);
      outcomeTimer = null;
      outcomeWatched.clear();
      if (heldTimer) clearTimeout(heldTimer);
      heldTimer = null;
      lastOutcomes.clear();
      unsubscribeTurnEnds?.(); unsubscribeTurnEnds = null;
      // 구성원 실패·무보고·정산 좌표는 보드 사실이다 — 플러그인이 내려가도 지우지 않는다(다음 기동이 그대로 이어 읽는다).
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = null;
    },
  };
  return service;
}
