import { randomUUID } from "node:crypto";
import { ResidentRoutineScheduler } from "../../execution/host/agent/resident-routines.js";
import { BOARD_WRITE_TOOL_NAMES } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import type { ConsoleIsolatedAgentHost, ConsoleResidentAgentHost } from "../../execution/host/agent/console-resident.js";
import { createCommodoreMemoryConsolidator } from "./memory-consolidation.js";
import type { MemoryConsolidationRequestResult } from "./memory-consolidation-types.js";
import type { AgentWorkStep } from "../../execution/host/agent/types.js";
import { CLAUDE_AUTO_COMPACT_RESERVE } from "../../execution/host/agent/agent-session.js";
import { Buffer } from "node:buffer";
import type { AgentInputBlock, AttachmentHost } from "../../execution/shared/agent.js";
import type { McpServerTools } from "../../execution/shared/admiral-mcp.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import { isAgentEffort } from "@fleet-console/protocol/features/models/shared/models";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import { DEFAULT_EXPERIMENT_SETTINGS, experimentAideSelection, type ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";

import { objectiveDelegation } from "../../objectives/shared/commodore-board.js";
import type { CommodoreAttachmentReader, CommodoreBoardWakeCode, CommodoreBoardAdapter, CommodoreBoardWatch, CommodoreTurnBindings } from "../../objectives/shared/commodore-board.js";
import { CommodoreStoreError, safeErrorCode } from "./errors.js";
import { classifyFailure, createCommodoreSession, type CommodoreSession, type CommodoreSessionCoordinates, type CommodoreTurnInput, type CommodoreTurnOutcome } from "./session.js";
import type { CommodoreStore } from "./store.js";
import { carriesPersonImages, findCoveredTaskforcePersonImages, isPersonSource } from "./memory-search.js";
import { createTaskforceRefRegistry, formatTaskforceEntryLine, formatTaskforceHeadLine, TASKFORCE_SHORT_REF, type TaskforceRefCounters, type TaskforceRefRegistry } from "./taskforce-refs.js";
import { messagePromptText } from "./prompt.js";
import { matchesAttachmentIds } from "../../execution/host/agent/resident-attachments.js";
import { ResidentSupervisor, type SessionOpen } from "../../execution/host/agent/resident-supervisor.js";
import { admiralQueryPrompt, type AdmiralQueryRequest } from "./admiral-query.js";
import { undeliveredMessageSeqs, type CommodoreUnheardWakes } from "@fleet-console/protocol/features/commodore/shared/contracts/delivery";
import { COMMODORE_CLI_FAILURE_CODES } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { MAX_COMMODORE_MESSAGE_IMAGE_BYTES, MAX_COMMODORE_TURN_IMAGE_BYTES, MAX_COMMODORE_TURN_MESSAGE_CHARS } from "@fleet-console/protocol/features/commodore/shared/contracts/attachment-budget";
import type { TaskforceAction, TaskforceEvent, TaskforceJudgingStatus, TaskforceLedgerEntry, TaskforceState } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import type { TaskforceStore } from "./taskforce/store.js";
import type { MemberTaskforces, RoomPosted } from "./taskforce/fleet-machine.js";
import type { RoomJudging, RoomJudgings } from "./taskforce/fleet-link.js";
import { contextWindowForModel, noteResidentUsage, refreshResidentContext, type ResidentContext } from "../../execution/host/agent/resident-events.js";
import { delegationHeadline } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreCompactAt, EMPTY_RUN_TOTALS, MAX_SCOPE_ITEMS, MAX_TRANSCRIPT_PAGE, type CommodoreEvent, type CommodoreRunStatus, type CommodoreRunTurn, type CommodoreTranscriptEntry, type CommodoreTurnSource } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

/**
 * 사령관별 감독자. 사건과 켜진 루틴만 깨우며 고정 주기는 없다.
 * 턴 중 사건은 다음 턴으로 모으고, 오류는 재시도한다. 실험 기능을 끄면 즉시 멈춘다.
 */

export { RETRY_DELAYS_MS, RETRY_STEADY_MS, RESIDENT_IDLE_MS as COMMODORE_IDLE_ROTATE_MS } from "../../execution/host/agent/resident-supervisor.js";
/** 다시 보내도 성공할 수 없는 입력 오류 — 재시도 큐에 돌려보내지 않고 그 메시지만 건너뛴다. */
const INPUT_POISON_FAILURES: ReadonlySet<string> = new Set(["attachment_not_found", "invalid_request", "image_too_large"]);
/**
 * 화면이 해결 동선을 말해야 하는 원인 — CLI가 없거나 로그인이 없다. 같은 원인으로 자동 재시도하지 않는다
 * (사람이 설치·로그인한 뒤 카드의 「다시 보내기」나 채팅의 「다시 확인」으로 잇는다).
 */
const CLI_CAUSE_FAILURES: ReadonlySet<string> = new Set(COMMODORE_CLI_FAILURE_CODES);
/**
 * 메시지 자체가 원인일 수 있는 턴 실패 — 새 세션으로 폴백한 턴에서 같은 배치가 또 실패하면 그 메시지를 격리한다.
 * 일시적 업스트림 오류(429·5xx·네트워크)와 세션 개설 실패는 메시지 탓이 아니므로 넣지 않는다(메시지를 잃지 않는다).
 */
const BATCH_POISON_FAILURES: ReadonlySet<string> = new Set(["turn_failed", "cli_exited", "invalid_request", "payload_too_large", "image_too_large", "prompt_too_long"]);
/** 깨움 이유를 모으는 시간. */
export const COALESCE_MS = 3_000;
/** TaskForce 사람 발언 묶음 — 마지막 발언 뒤 이만큼 기다리고, 처음 발언부터 최대 이만큼까지만 미룬다. */
export const TF_PERSON_QUIET_MS = 10_000;
export const TF_PERSON_MAX_MS = 30_000;
/** TaskForce 사령관 발언 묶음 — 같이 깬 성원의 판단이 끝나길 기다리는 최대 시간과 확인 간격. */
export const TF_COMMODORE_MAX_MS = 90_000;
const TF_COMMODORE_POLL_MS = 1_000;
const RECENT_ACTIONS = 12;

export interface CommodoreSupervisorDeps {
  readonly store: CommodoreStore;
  readonly theaterIds: (commodoreId: string) => readonly string[];
  readonly cwd: (commodoreId: string) => string | null;
  readonly agent: ConsoleResidentAgentHost;
  readonly accountRevision?: (model: string) => number;
  /** 메모리 정리 전용 단기 격리 세션 호스트. 없으면 정리는 모델을 부르지 않고 종료한다. */
  readonly isolatedAgent?: ConsoleIsolatedAgentHost;
  /** 메모리 정리 단기 세션 타임아웃(ms). 생략 시 기본값. */
  readonly memoryConsolidationTimeoutMs?: number;
  readonly attachments?: AttachmentHost;
  readonly experiments: () => ConsoleExperimentSettings;
  readonly subscribeExperiments?: (listener: () => void) => () => void;
  /**
   * Console의 모델 로스터 해석 — 저장 좌표를 Agent SDK wire id로 풀고, Gateway에서 끈 모델은 저장값을 고쳐 쓰지 않은 채
   * 폴백 좌표로 연다. 없는 호스트에서는 저장 좌표를 그대로 쓴다.
   */
  readonly models?: Pick<ModelRosterHost, "resolve" | "pinClaudeVersion">;
  /** Theater 의 이름과 루트 실경로 — 모르면 null(잊힌·떨어진 Theater). */
  readonly theater: (commodoreId: string, theaterId: string) => { readonly label: string; readonly root: string } | null;
  readonly board: () => CommodoreBoardAdapter | null;
  /** 사령관 자신의 생성 도구 — 목표 보드의 권한·귀속 감싸기와 별개로 같은 턴 바인딩을 쓴다. */
  readonly managementTools?: (commodoreId: string, turn: CommodoreTurnBindings) => readonly ConsoleMcpTool[];
  /** 사령관 세션에만 싣는 모델 도구 묶음. */
  readonly modelTools?: import("../../execution/shared/agent.js").AgentToolGroup;
  /** 전역 설치 플러그인을 세션을 여는 순간 푼다. */
  readonly plugins?: () => readonly import("./plugins.js").ResolvedPlugin[];
  readonly emit: (event: CommodoreEvent) => void;
  readonly now?: () => number;
  readonly isDeleting?: (commodoreId: string) => boolean;
  /**
   * TaskForce 원장 — 판단·깨움 런타임. 없으면 TF 깨움·판단을 모두 쉬고 TF 도구는 거절한다.
   * 저장소는 판단 대상 항목·chain·readSeq의 주인이고, 여기서 깨움·판단 상태만 얹는다.
   */
  readonly taskforce?: TaskforceStore | MemberTaskforces;
  /** 함대의 다른 머신에 사는 사령관. 이 콘솔 하나만 쓰면 없다. */
  readonly farCommodore?: (commodoreId: string) => { readonly alias?: string; readonly live: boolean } | undefined;
  /** `commodore` 채널로 나가는 TF 사건 — 화면이 판단 중 표시를 그린다. */
  readonly onTaskforceEvent?: (event: TaskforceEvent) => void;
  /** 이 사령관의 설명 제안 도구. 없으면 그 제안 도구를 싣지 않는다. */
  readonly proposals?: (commodoreId: string) => import("./description-proposals.js").CommodoreDescriptionProposals;
  /** 이 사령관의 응답 말투 — 조립이 아바타 책에서 읽어 주입한다. 세션을 열 때 한 번 읽고, 없으면 기본 말투다. */
  readonly voiceOf?: (commodoreId: string) => import("./prompt.js").CommodoreVoice | null;
  /**
   * Console의 로컬 오류 로그(`errors.jsonl`) 포트 — 조립부가 건넨다. 세션이 턴 실패 원문을 여기 남긴다.
   * 없으면 기록하지 않고, Console의 다른 실패 기록과 같은 파일에 쌓인다.
   */
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

/** 한 턴을 여는 실행 좌표. `model`은 Agent SDK wire id다. */
interface RunCoordinates extends CommodoreSessionCoordinates {
  readonly accountRevision?: number;
  readonly contextWindow: number;
  /** 로스터 폴백으로 섰으면 실행 기록에 남길 사유(`fallback:<reason>:<model>`). */
  readonly fallback?: string;
}

export interface CommodoreSupervisor {
  /** 실험 기능과 보드가 준비되면 사람 메시지를 받는다. */
  acceptsMessage(commodoreId: string): boolean;
  /**
   * 다음 턴을 새 세션으로 연다 — 고른 플러그인 목록은 그대로지만 그 MCP 의 키나 토큰이 바뀌어, 살아 있는 자식의 환경·연결이
   * 낡았다. 실행기가 없으면 다음 실행기가 어차피 새 세션으로 연다.
   */
  replaceSessionNext(commodoreId: string): void;
  /** 지금 상태 — 감독자가 모르는 Theater(돌지 않는)는 null. */
  status(commodoreId: string): Omit<CommodoreRunStatus, "totals"> | null;
  /** 세션이 없어도 이 사령관의 해석된 모델·강도. 저장된 사령관이 없으면 null. */
  coordinates(commodoreId: string): { readonly model: string; readonly effort?: string } | null;
  /** 일회 실행이 쓸 모델·강도. 지금 돌 수 없는 사령관이면 null. */
  speechCoordinates(commodoreId: string): Promise<{ readonly model: string; readonly effort?: RunCoordinates["effort"] } | null>;
  /** 재시도 대기를 지금 깨운다. 그 상태가 아니면 `commodore_not_retrying`. */
  retry(commodoreId: string): Promise<void>;
  /** 재시도 대기를 새 세션으로 깨운다 — 대화 전체를 지우지 않고 막힌 세션만 바꾼다. 그 상태가 아니면 `commodore_not_retrying`. */
  retryNewSession(commodoreId: string): Promise<void>;
  /** 재시도를 기다리는 실패 메시지 한 건을 건너뛴다. 그런 메시지가 없으면 `commodore_not_retrying`. */
  skipFailed(commodoreId: string): Promise<void>;
  /** 진행 중인 턴만 멈춘다. 세션·대기 입력·자율 운영은 그대로 둔다. */
  stopTurn(commodoreId: string): Promise<void>;
  /** 진행 턴·대기 메시지를 거두고 요약 없이 새 문맥으로 시작한다. 기록 파일도 지운다. */
  clear(commodoreId: string): Promise<void>;
  stopForDeletion(commodoreId: string): Promise<void>;
  /** 실험 기능을 다시 읽어 자동 운영할 사령관을 세운다. */
  sync(reason?: string): void;
  /** 방에서 누가 판단 중이고 어떻게 끝났는지. 다른 머신의 성원 것은 그 머신이 알려 준다. */
  readonly taskforceJudging: {
    read(taskforceId: string, members?: ReadonlySet<string>): RoomJudgings;
    /** `known` 뒤에 온 지목은 그 머신이 아직 모르므로 남긴다. */
    report(taskforceId: string, members: Iterable<string>, judging: RoomJudgings, known: number): void;
  };
  /** 이 방의 말을 읽고 답하는 중인 사령관이 있다. */
  taskforceBusy(taskforceId: string): boolean;
  /** 방을 새로 받았다. 읽지 않은 말이 있으면 판단으로 깨운다. */
  requeueTaskforces(commodoreIds: readonly string[]): void;
  /** 설명 제안이 결말 났다. 실행 중이 아니면 깨우지 않는다 — 제안 목록 도구가 결말을 남긴다. */
  noteProposal(commodoreId: string, kind: "description-proposal", outcome: string): void;
  /** 수동 메모리 정리를 요청한다 — 유휴면 즉시 시작, 바쁘면 다음 유휴 기회에 실행, 후보 없거나 미지원이면 모델 호출 없이 종료. */
  consolidateMemory(commodoreId: string): MemoryConsolidationRequestResult;
  enqueueAdmiralQuery(commodoreId: string, request: AdmiralQueryRequest): void;
  /** 답을 더는 기다리지 않는 제독 질문을 끊는다. 기다리던 다른 일은 바로 잇는다. */
  cancelAdmiralQuery(commodoreId: string, queryId: string): void;
  /**
   * 제독 위임 하나만 거둔다 — 줄에 있으면 빼고, 그 위임으로 도는 턴이면 멈춘다. 남은 질문과 답도 닫아 다시 깨우지 않게 한다.
   * `stopTurn`과 달리 줄 서 있던 다른 말·연락·목표 깨움은 멈추지 않고 바로 잇는다.
   */
  recallDelegation(commodoreId: string, delegationId: string, messageSeq?: number): "queued" | "running" | "none";
  dispose(): Promise<void>;
}

type Phase = CommodoreRunStatus["phase"];

/**
 * 깨움 이유 코드 — 기록에는 `code` 또는 `code:N` 토큰으로 남고(화면이 로케일로 옮긴다), 모델에게는 영어 문장으로 간다.
 * 수가 붙는 코드는 절대값(지금 그 상태인 목표 수)이다.
 */
export type WakeCode = "settled" | "routine" | "description" | "description-proposal" | "message" | "mail" | "taskforce" | "status" | "decision" | "review" | "criteria" | "pending" | "planned" | "followup" | "followup-failed" | "member-failed" | "stalled" | "empty" | "restart" | "started" | "retry" | "rotated" | "answered" | "returned" | "resume-failed" | "consultation" | "errands";

const STATUS_DETAILS = 8;
/** 제독이 거둔 위임의 `skipped` 사유. */
export const RECALLED = "delegation_recalled";
/** 위임은 한 건씩 돈다. 묶음의 첫 말이 위임이면 나머지도 그 위임이다. */
const skippedOf = (message: { readonly admiralDelegationId?: string } | undefined) => message?.admiralDelegationId ? { admiralDelegationId: message.admiralDelegationId } : {};
/** 거둔 요청이 남은 세션에 알리는 말. 다시 맡기면 할 수 있어야 한다. */
const recalledSentence = (request: string) => `The Admiral canceled ${JSON.stringify(request)}. Unless asked again, don't resume it or save it as an errand`;

interface RoutineAttempt { readonly id: string; readonly name: string; readonly task: string; readonly once: boolean }

interface PendingReason {
  count?: number;
  /** 실패 재시도의 루틴. 일회성 소비와 사람의 반복 루틴 취소를 구별한다. */
  routines?: RoutineAttempt[];
  readonly details: string[];
  /** 이 이유를 낸 목표(상태·정체)와 그 목표가 보탠 상세 — 범위 줄과, 돌려받은 목표의 사유를 걷는 데 쓴다. 보드 대기 코드는 턴 직전 보드에서 다시 찾는다. */
  ids?: Map<string, string[]>;
}

/** 보드 대기 상태의 코드 — 수는 턴 직전의 보드에서 다시 센다. */
const BOARD_CODES: ReadonlySet<WakeCode> = new Set<WakeCode>(["criteria", "review", "followup", "followup-failed", "member-failed", "pending", "planned"]);
/** 끌 때 듣지 못하면 다음 기동이 다시 볼 보드 깨움 — 사람의 말·연락·답은 따로 남아 다시 실린다. */
const UNHEARD_CODES: ReadonlySet<WakeCode> = new Set<WakeCode>([...BOARD_CODES, "settled", "status", "stalled", "empty", "returned", "resume-failed"]);
/** TF 판단 턴의 조용함을 깨지 않는 이유 — 세션 수명주기(교대·재시작·재시도)는 깨움 문장만 보탤 뿐 말할 이유가 아니다. */
const QUIET_OK_REASONS: ReadonlySet<WakeCode> = new Set<WakeCode>(["taskforce", "rotated", "restart", "started", "retry", "resume-failed"]);
/** 세션 수명주기 표식 — 단독 깨움 원인이 아니므로 사람 입력 전용 턴의 기원(`human`)을 `mixed`로 바꾸지 않는다. */
const SESSION_LIFECYCLE_CODES: ReadonlySet<WakeCode> = new Set<WakeCode>(["rotated", "restart", "started", "retry"]);
/** 목표 단위에 매이지 않는 깨움 — 함께 묶이면 단일 목표 `threadObjectiveId` 귀속을 보류한다. */
const NON_OBJECTIVE_WAKE_CODES: ReadonlySet<WakeCode> = new Set<WakeCode>(["mail", "routine", "description", "description-proposal", "taskforce", "empty", "errands"]);

/** 깨움 문장의 질문 가리킴 — 첫 질문 앞부분. 답은 asks 도구에 있다. */
const askDetail = (question: string) => `your question "${question.length > 60 ? `${question.slice(0, 59)}…` : question}" (read asks)`;

export function wakeToken(code: WakeCode, count?: number): string {
  return count === undefined ? code : `${code}:${count}`;
}

function wakeSentence(code: WakeCode, reason: PendingReason): string {
  const n = reason.count ?? 0;
  const plural = (noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const tail = reason.details.length ? `: ${reason.details.join("; ")}` : "";
  switch (code) {
    case "settled": return `${plural("objective group")} went idle${tail}`;
    case "routine": return `routine${tail}`;
    case "description": return `description changed${tail}`;
    case "description-proposal": {
      const count = reason.count ?? 1;
      return `${count} description proposal${count === 1 ? "" : "s"} you made ${count === 1 ? "was" : "were"} settled${tail}`;
    }
    case "message": return "the person sent you a message (quoted below)";
    case "mail": return "another Commodore sent you a message (their words, not the person's; quoted below)";
    case "taskforce": return "a TaskForce you belong to has new utterances for you";
    case "status": {
      const shown = reason.details.slice(-STATUS_DETAILS);
      const more = reason.details.length - shown.length;
      return `${plural("objective status change")}: ${shown.join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
    }
    case "decision": return `inbox: ${plural("decision request")}`;
    case "review": return `inbox: ${n} awaiting review`;
    case "criteria": return `inbox: ${plural("criteria proposal")}`;
    case "pending": return `inbox: ${plural("objective")} not commenced`;
    case "planned": return `inbox: ${plural("objective")} ${n === 1 ? "has" : "have"} a lineup ready to commence`;
    case "followup": return `inbox: ${plural("open follow-up candidate")}`;
    case "followup-failed": return `inbox: ${plural("failed or unconfirmed follow-up creation")}`;
    case "member-failed": return `inbox: ${plural("objective with a failed member turn")}`;
    case "stalled": return `${plural("stalled objective")}${tail}`;
    case "empty": return "the board has no open objective you operate";
    case "restart": return "Console restarted";
    case "errands": return `Console restarted with ${plural("unfinished errand")} of yours`;
    case "resume-failed": return `${plural("objective")} could not continue on its own${tail}`;
    case "started": return "autonomous operation started";
    case "retry": return "retry requested by the person";
    case "rotated": return "your session was replaced";
    case "consultation": return `a consultation is waiting${tail}`;
    case "answered": return `the person answered ${plural("item")} you handed or asked them${tail}`;
    case "returned": return `the person returned ${plural("item")} to you${tail}`;
    default: return code;
  }
}

interface QueuedMessage {
  readonly admiralDelegationId?: string;
  readonly seq: number;
  readonly text: string;
  readonly threadObjectiveId?: string;
  readonly messageId?: string;
  readonly attachments?: readonly { readonly id: string }[];
  readonly imageBytes?: number;
  readonly mentions?: readonly { readonly id: string; readonly alias: string }[];
}

type ReceivedMessage = Extract<CommodoreTranscriptEntry, { kind: "received" }>;

interface Runner extends ResidentContext {
  readonly commodoreId: string;
  readonly resident: ResidentSupervisor<CommodoreSession, QueuedMessage>;
  readonly queries: AdmiralQueryRequest[];
  /** 질문 중 새로 생긴 깨움만 재예약한다. 중지 전에 보류한 입력은 자동으로 되살리지 않는다. */
  queryWakePending: boolean;
  /** 제독 읽기 전용 질문이 지금 돌고 있다 — phase는 일반 턴과 같지만 steer·첨부·1:1 귀속은 받지 않는다. */
  queryActive: boolean;
  activeQuery: { readonly id: string; cancelled: boolean } | null;
  /** 지금 차례가 맡은 제독 위임. 고른 때부터 정산이 끝날 때까지 둔다. 그 사이에 거둔 위임은 줄로 돌아가지 않는다. */
  turnDelegation: { readonly id: string; recalled: boolean } | null;
  /** 자동 턴이 queued 주 턴을 잠시 세웠을 때 복원할 주 턴 문맥. */
  savedPrimaryTurnDelegation: { readonly id: string; recalled: boolean } | null;
  savedPrimaryCurrentTurn: CommodoreRunTurn | null;
  /** 이 실행기에서 이미 거둔 제독 위임 — 백그라운드 작업이 나중에 끝나 자동 턴을 열어도 도구·보고를 막는다. */
  readonly recalledDelegations: Set<string>;
  /** 끝나기 전에 거둔 요청들과 그것이 문맥에 남은 세션. 이 말을 실은 턴 하나가 같은 세션에서 성공할 때까지 알린다. */
  recalledIn: { readonly session: CommodoreSession; readonly requests: readonly string[] } | null;
  /** 자식이 스스로 연 턴(백그라운드 완료·늦게 집힌 steer)의 수명. */
  runtimeTurnActive: boolean;
  runtimeTurnDone: Promise<void> | null;
  runtimeTurnRelease: (() => void) | null;
  runtimeTurnSession: CommodoreSession | null;
  /** 막 연 세션의 첫 실제 턴에만 TF 이력을 보탠다. 빈 깨움은 이 표시를 소비하지 않는다. */
  sessionFirstTurn: boolean;
  phase: Phase;
  reason?: string;
  nextWakeAt?: number;
  /** 도는 턴 안에서 지금 하는 일의 계열 — `run.step`으로 방송된다. 턴이 아니면 null. */
  step: AgentWorkStep | null;
  /** 도는 턴의 기원·목표 패널 귀속 메타 — `run.turn`으로 방송된다. 턴이 아니면 null. */
  currentTurn: CommodoreRunTurn | null;
  /** 다음 턴에 실을 이유 — 코드마다 하나, 순서 보존. */
  pending: Map<WakeCode, PendingReason>;
  boardWakes: Map<string, Map<WakeCode, PendingReason>>;
  /** 사람의 메시지 — 다음 턴에 그대로 실린다. seq 는 기록의 그 줄이다(끌 때 싣지 못한 것을 「전달되지 않음」으로 가리킨다). */
  messages: QueuedMessage[];
  /** 제독 위임의 답은 다른 질문·대화와 합치지 않고 해당 위임의 후속 턴으로 연다. */
  admiralAnswers: Map<string, string>;
  /** 다른 사령관의 말은 사람 입력·권한 큐에 절대 섞지 않는다. */
  mail: ReceivedMessage[];
  /** 지금 턴에 새로 전달된 판단 대상만 담는다. 읽은 이력과 인용문은 제외한다. */
  tfJudgedSeqs?: ReadonlyMap<string, readonly number[]>;
  /** 도는 턴에 TF 원장에 남긴 말 — 성공한 턴이 보드 쓰기 묶음을 그 말 아래에 덧붙인다. */
  /** 끊긴 동안 한 말은 `after`에 부탁 번호를 두고, 자리는 아직 없다. */
  tfPosts: { readonly taskforceId: string; readonly seq: number; readonly after?: string }[];
  turnSent: Set<string>;
  /** 이번 턴에 실은 메시지만 보드 도구가 복사할 수 있다. 대기·과거 메시지는 권한이 아니다. */
  turnMessages: readonly QueuedMessage[];
  /** 이번 턴에 실은 사령관 연락 — 사람 메시지와 같은 ID 공간으로 복사한다. */
  turnMail: readonly ReceivedMessage[];
  /**
   * 직전 실패 턴이 실었던 선두 메시지의 seq — 새 세션으로 폴백한 턴이 같은 배치로 또 실패하면 그 메시지 때문이다.
   * 격리하거나 성공하면 비운다.
   */
  failedBatch: number | null;
  /** CLI 원인으로 「미배달」을 남긴 말 — 다시 보내기가 전달하면 그 표시를 닫는다. */
  cliUndelivered: Set<number>;
  /** 격리 뒤 후속 메시지를 재시도 간격 없이 바로 다음 턴으로 넘긴다 — 턴이 도는 중이면 그 턴이 끝난 뒤. */
  immediateNext: boolean;
  coalesce: ReturnType<typeof setTimeout> | null;
  readonly routineScheduler: ResidentRoutineScheduler;
  stopping: boolean;
  /** 사람이 멈춘 턴의 정산 중 — 듣지 못한 입력은 보존하되 스스로 재시작하지 않는다. */
  turnStopRequested: boolean;
  /** 중지 요청 이후 새로 도착한 사람 메시지가 있다 — 정산이 끝나면 다음 턴을 예약한다. */
  postStopMessageArrived: boolean;
  recentActions: string[];
  /** 실제 첫 턴까지 붙든다 — 보드 사유가 사라져 방금 연 세션이 쉬어도 요약을 잃지 않는다. */
  replacementSummary?: readonly string[];
  /** 새 세션이 하던 일 목록을 아직 받지 않았다. 요약과 같은 턴에 한 번 싣는다. Clear 뒤 요약이 없어도 싣는다. */
  errandsUnseen: boolean;
  /** 세션 교대에도 유지하는 모델 전용 일회성 진단 — 원장·상태에는 싣지 않는다. */
  openUIFeedback?: string;
  board: CommodoreBoardWatch | null;
  stalledReported: Set<string>;
  /** 끌 때 아직 턴이 듣지 못한 보드 깨움 — stop() 이 기록에 남긴다. */
  unheard: { codes: Set<WakeCode>; ids: Set<string>; all: boolean };
}

export function createCommodoreSupervisor(deps: CommodoreSupervisorDeps): CommodoreSupervisor {
  const now = deps.now ?? Date.now;
  const runners = new Map<string, Runner>();
  const clears = new Map<string, Promise<void>>();
  const stops = new Map<string, Promise<void>>();
  const cleanups: (() => void)[] = [];
  let disposed = false;

  const releaseMessages = (runner: Runner, messages: readonly QueuedMessage[]) => {
    for (const message of messages) if (message.messageId) deps.attachments?.release(runner.commodoreId, message.messageId);
  };
  // 사람 메시지 이미지 — 제독 위임은 받는 쪽 보존 사본에서, 사람이 직접 보낸 말은 전달 대기 원본에서 읽는다.
  const readMessageImages = (commodoreId: string, message: Pick<QueuedMessage, "messageId" | "attachments" | "admiralDelegationId">): ReturnType<AttachmentHost["read"]> => {
    if (!message.messageId || !message.attachments?.length) throw new Error("attachment_not_found");
    const images = message.admiralDelegationId
      ? message.attachments.flatMap((attachment) => {
          const image = deps.store.images.read(commodoreId, message.messageId!, attachment.id);
          return image ? [image] : [];
        })
      : deps.attachments?.read(commodoreId, message.messageId) ?? [];
    if (!matchesAttachmentIds(images, message.attachments.map(({ id }) => id))) throw new Error("attachment_not_found");
    return images;
  };
  const inTurn = (runner: Runner) => !disposed && !runner.stopping && !runner.turnStopRequested && runner.phase === "turn" && !runner.queryActive;
  const findRetainedHumanMessages = (commodoreId: string, needed: ReadonlySet<string>): ReadonlyMap<string, string> => {
    const found = new Map<string, string>();
    if (!needed.size) return found;
    let before: number | undefined;
    for (;;) {
      let page;
      try { page = deps.store.transcriptRead(commodoreId, { limit: MAX_TRANSCRIPT_PAGE, ...(before === undefined ? {} : { before }) }); }
      catch { break; }
      for (let index = page.entries.length - 1; index >= 0; index -= 1) {
        const entry = page.entries[index]!;
        if (entry.kind !== "message" || !entry.messageId || !entry.attachments?.length) continue;
        for (const attachment of entry.attachments) {
          if (needed.has(attachment.id) && !found.has(attachment.id)) found.set(attachment.id, entry.messageId);
        }
      }
      if (found.size >= needed.size || !page.hasMore || !page.entries.length) break;
      before = page.entries[0]!.seq;
    }
    return found;
  };
  const turnAttachments = (runner: Runner, options: { readonly allowTaskforce?: boolean } = {}): CommodoreAttachmentReader => (ids) => {
    const unavailable = () => new CommodoreStoreError("attachment_not_available", undefined, { hint: "Use image IDs allowed by this tool. If an image is unavailable, ask the person to resend it." });
    if (!inTurn(runner)) throw unavailable();
    const missing = new Set<string>();
    const preliminary = ids.map((id) => {
      const human = runner.turnMessages.find((entry) => entry.messageId && entry.attachments?.some((image) => image.id === id));
      if (human?.messageId) return { id, messageId: human.messageId, kind: "human" as const };
      const peer = runner.turnMail.find((entry) => entry.messageId && entry.attachments?.some((image) => image.id === id));
      if (peer?.messageId) return { id, messageId: peer.messageId, kind: "mail" as const };
      missing.add(id);
      return { id, messageId: "", kind: "retained" as const };
    });
    const retainedMessages = findRetainedHumanMessages(runner.commodoreId, missing);
    const stillMissing = new Set([...missing].filter((id) => !retainedMessages.has(id)));
    // 보드 도구는 참여 검증된 구간의 TaskForce 사람 이미지도 브리핑으로 복사할 수 있다. 사령관 간 1:1 연락에는 열지 않는다.
    const retainedTaskforce = options.allowTaskforce && stillMissing.size > 0 && deps.taskforce
      ? findCoveredTaskforcePersonImages(runner.commodoreId, stillMissing, deps.taskforce)
      : new Map<string, { readonly taskforceId: string; readonly seq: number }>();
    type SelectedAttachment =
      | { readonly id: string; readonly messageId: string; readonly kind: "human" }
      | { readonly id: string; readonly messageId: string; readonly kind: "mail" }
      | { readonly id: string; readonly messageId: string; readonly kind: "retained" }
      | { readonly id: string; readonly taskforceId: string; readonly seq: number; readonly kind: "taskforce" };
    const selected = preliminary.map((item): SelectedAttachment => {
      if (item.kind !== "retained") return item;
      const messageId = retainedMessages.get(item.id);
      if (messageId) return { id: item.id, messageId, kind: "retained" as const };
      const tfRef = retainedTaskforce.get(item.id);
      if (tfRef) return { id: item.id, taskforceId: tfRef.taskforceId, seq: tfRef.seq, kind: "taskforce" as const };
      throw unavailable();
    });
    const humanMessages = new Map<string, ReturnType<AttachmentHost["read"]>>();
    const mailImages = new Map<string, { id: string; mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; bytes: Uint8Array }>();
    const retainedImages = new Map<string, { id: string; mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; bytes: Uint8Array }>();
    const taskforceImages = new Map<string, { id: string; mime: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; bytes: Uint8Array }>();
    for (const item of selected) {
      if (item.kind === "human") {
        if (humanMessages.has(item.messageId)) continue;
        const message = runner.turnMessages.find((entry) => entry.messageId === item.messageId);
        try { humanMessages.set(item.messageId, readMessageImages(runner.commodoreId, message ?? {})); }
        catch { throw unavailable(); }
      } else if (item.kind === "mail") {
        if (mailImages.has(item.messageId)) continue;
        try {
          const entry = runner.turnMail.find((mail) => mail.messageId === item.messageId);
          const images = (entry?.attachments ?? []).map((attachment) => {
            const image = deps.store.images.read(runner.commodoreId, item.messageId, attachment.id);
            if (!image) throw unavailable();
            return image;
          });
          for (const image of images) mailImages.set(`${item.messageId}:${image.id}`, image);
        } catch (error) {
          if (error instanceof CommodoreStoreError) throw error;
          throw unavailable();
        }
      } else if (item.kind === "retained") {
        const key = `${item.messageId}:${item.id}`;
        if (retainedImages.has(key)) continue;
        const image = deps.store.images.read(runner.commodoreId, item.messageId, item.id);
        if (!image) throw unavailable();
        retainedImages.set(key, image);
      } else {
        const key = `${item.taskforceId}:${item.seq}:${item.id}`;
        if (taskforceImages.has(key)) continue;
        if (!deps.taskforce) throw unavailable();
        const image = deps.taskforce.readImage(item.taskforceId, item.seq, item.id);
        if (!image) throw unavailable();
        taskforceImages.set(key, { id: item.id, mime: image.mime, bytes: image.bytes });
      }
    }
    return selected.map((item) => {
      if (item.kind === "human") {
        const image = humanMessages.get(item.messageId)!.find((entry) => entry.id === item.id);
        if (!image) throw unavailable();
        return image;
      }
      if (item.kind === "mail") {
        const image = mailImages.get(`${item.messageId}:${item.id}`);
        if (!image) throw unavailable();
        return image;
      }
      if (item.kind === "retained") {
        const image = retainedImages.get(`${item.messageId}:${item.id}`);
        if (!image) throw unavailable();
        return image;
      }
      const image = taskforceImages.get(`${item.taskforceId}:${item.seq}:${item.id}`);
      if (!image) throw unavailable();
      return image;
    });
  };
  const tfRefCounters = new Map<string, TaskforceRefCounters>();
  const taskforceCountersFor = (commodoreId: string): TaskforceRefCounters => {
    let counters = tfRefCounters.get(commodoreId);
    if (!counters) { counters = { room: 1, member: 1 }; tfRefCounters.set(commodoreId, counters); }
    return counters;
  };
  const pendingSize = (runner: Runner) => runner.pending.size + runner.boardWakes.size;
  const ownerOf = (runner: Runner, id: string) => deps.store.route(runner.commodoreId, id,
    objectiveDelegation(deps.board()?.objective(runner.commodoreId, id)));
  // 대기 중 위임이 바뀔 수 있다. 목표별로 보관하고 턴에 싣는 순간에만 수신처별로 합친다.
  const boardQueue = (runner: Runner, id: string) => {
    let queue = runner.boardWakes.get(id);
    if (!queue) runner.boardWakes.set(id, queue = new Map());
    return queue;
  };
  const mergeReasons = (queue: Map<WakeCode, PendingReason>, entries: Iterable<[WakeCode, PendingReason]>) => {
    for (const [code, reason] of entries) {
      const prior = queue.get(code);
      if (!prior) { queue.set(code, reason); continue; }
      queue.set(code, {
        count: prior.count === undefined && reason.count === undefined ? undefined : (prior.count ?? 0) + (reason.count ?? 0),
        details: [...new Set([...prior.details, ...reason.details])],
        ids: new Map([...(prior.ids ?? []), ...(reason.ids ?? [])]),
      });
    }
  };
  /** 함대 콘솔에 있는 방의 그림을 브리핑에 붙이려면 먼저 받아 온다. */
  const withFarImages = (tool: ConsoleMcpTool): ConsoleMcpTool => {
    const { taskforce } = deps;
    if (!taskforce || !("isFar" in taskforce)) return tool;
    return { ...tool, execute: async (...args) => {
      const ids = [...new Set(JSON.stringify(args[0] ?? null).match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu) ?? [])];
      if (ids.length && taskforce.list().some((row) => taskforce.isFar(row.id))) await taskforce.fetchImages(ids);
      return tool.execute(...args);
    } };
  };
  const boardTools = (runner: Runner, taskforceRefs?: TaskforceRefRegistry): readonly ConsoleMcpTool[] => {
    const readBriefImages: CommodoreAttachmentReader = (ids) => {
      const board = deps.board();
      const reader = board?.briefImages?.(runner.commodoreId);
      if (!reader) throw new CommodoreStoreError("attachment_not_available", undefined, { hint: "Use image IDs allowed by this tool. If an image is unavailable, ask the person to resend it." });
      return reader(ids);
    };
    const stopping = () => disposed || runner.stopping || runner.turnStopRequested;
    const boardTurn: CommodoreTurnBindings = {
      delegationId: () => runner.turnDelegation?.id,
      readAttachments: turnAttachments(runner, { allowTaskforce: true }),
      isPersonSource: (anchor) => {
        if (TASKFORCE_SHORT_REF.test(anchor.source)) {
          const resolved = taskforceRefs?.resolveRoom(anchor.source);
          if (!resolved?.ok) return false;
          return isPersonSource(runner.commodoreId, { ...anchor, source: resolved.taskforceId }, deps);
        }
        return isPersonSource(runner.commodoreId, anchor, deps);
      },
      ...(taskforceRefs ? { resolveTaskforceId: (refOrId: string) => taskforceRefs.resolveRoomOrThrow(refOrId) } : {}),
      readBriefImages,
      stopping,
    };
    const managementTurn: CommodoreTurnBindings = {
      readAttachments: turnAttachments(runner),
      readBriefImages,
      answering: (peerId) => {
        const [mail, more] = runner.turnMail.filter((entry) => entry.from.id === peerId);
        return more ? undefined : mail?.messageId;
      },
      stopping,
    };
    return [
      ...(deps.board()?.tools(runner.commodoreId, boardTurn) ?? []).map((tool) => runner.board?.attribute(tool, boardTurn) ?? tool).map(withFarImages),
      ...(deps.managementTools?.(runner.commodoreId, managementTurn) ?? []),
    ];
  };

  const takeUndelivered = (runner: Runner) => {
    const messages = runner.messages.splice(0);
    releaseMessages(runner, messages);
    return messages.map((message) => message.seq);
  };
  const settings = () => { try { return deps.experiments(); } catch { return DEFAULT_EXPERIMENT_SETTINGS; } };
  const canRun = (commodoreId: string) => !deps.isDeleting?.(commodoreId) && settings().commodore && deps.store.read(commodoreId) !== null && deps.cwd(commodoreId) !== null && deps.board() !== null;
  const resolveLanguage = (commodoreId: string): "en" | "ko" => deps.store.read(commodoreId)?.language ?? deps.board()?.language?.(commodoreId) ?? "en";
  /** 실행 좌표 — Theater 좌표, 없으면 고정 기본값(Opus/High)을 로스터(`agent` 대상)에 대조한다. 턴마다 다시 푼다. */
  const resolveCoordinates = (commodoreId: string): RunCoordinates => {
    const state = deps.store.read(commodoreId);
    const stored = state?.model && state.effort ? { model: state.model, effort: state.effort } : experimentAideSelection(settings(), "commodore");
    if (!deps.models) return { model: stored.model, effort: stored.effort, contextWindow: contextWindowForModel(stored.model) };
    const resolved = deps.models.resolve(stored, "agent");
    // 사람이 고른 속도는 그 모델이 그대로 설 때만 싣는다 — 폴백 모델이나 그 등급을 받지 않는 모델에는 명시하지 않는다(설정을 따른다).
    const selectedSpeed = state?.speed ?? (state?.fast === true ? "fast" : state?.fast === false ? "standard" : undefined);
    const speedSupported = selectedSpeed === "ultrafast"
      ? resolved.row?.ultrafastSupported === true
      : selectedSpeed === "fast"
        ? resolved.row?.fastSupported === true
        : selectedSpeed === "standard";
    const speed = selectedSpeed && state?.model && !resolved.fallback && speedSupported
      ? { model: resolved.model, speed: selectedSpeed }
      : undefined;
    return {
      model: resolved.wireModel,
      ...(isAgentEffort(resolved.effort) ? { effort: resolved.effort } : {}),
      ...(speed ? { speed } : {}),
      contextWindow: resolved.row?.contextWindow ?? contextWindowForModel(resolved.model),
      // 실행 기록에는 사유와 실제로 도는 모델 id만 남긴다.
      ...(resolved.fallback ? { fallback: `fallback:${resolved.reason ?? "model_off"}:${resolved.model}` } : {}),
    };
  };

  const pinnedCoordinates = async (commodoreId: string) => {
    const coordinates = resolveCoordinates(commodoreId);
    const model = await deps.models?.pinClaudeVersion?.(coordinates.model).catch(() => coordinates.model) ?? coordinates.model;
    return { model, ...(coordinates.effort ? { effort: coordinates.effort } : {}) };
  };

  const isRunnerIdle = (commodoreId: string): boolean => {
    const runner = runners.get(commodoreId);
    return !!runner
      && !runner.stopping
      && !runner.runtimeTurnActive
      && !runner.queries.length
      && !runner.resident.inflight
      && !runner.resident.reclaiming
      && runner.resident.session?.hasBackgroundTasks() !== true
      && runner.phase === "idle"
      && pendingSize(runner) === 0
      && runner.messages.length === 0
      && runner.mail.length === 0
      && runner.resident.hosted.size === 0;
  };
  const consolidator = createCommodoreMemoryConsolidator({
    store: deps.store,
    ...(deps.isolatedAgent ? { isolatedAgent: deps.isolatedAgent } : {}),
    board: deps.board,
    ...(deps.taskforce ? { taskforce: deps.taskforce } : {}),
    canRun,
    isIdle: isRunnerIdle,
    resolveCoordinates: async (commodoreId) => deps.store.read(commodoreId) ? pinnedCoordinates(commodoreId) : null,
    now,
    ...(deps.memoryConsolidationTimeoutMs !== undefined ? { timeoutMs: deps.memoryConsolidationTimeoutMs } : {}),
    ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}),
  });

  const statusOf = (runner: Runner): Omit<CommodoreRunStatus, "totals"> => ({ phase: runner.phase, ...(runner.step ? { step: runner.step } : {}), ...(runner.phase === "turn" && runner.currentTurn ? { turn: runner.currentTurn } : {}), ...runner.routineScheduler.status(), ...(runner.reason ? { reason: runner.reason } : {}), ...(runner.nextWakeAt ? { nextWakeAt: runner.nextWakeAt } : {}), ...(runner.stalledReported.size ? { stalled: [...runner.stalledReported] } : {}), ...(runner.contextWindow > 0 && (runner.lastInputTokens > 0 || runner.contextDetail !== null) ? { context: { window: runner.contextWindow, inputTokens: runner.lastInputTokens, ...(runner.compactAt !== null ? { compactAt: runner.compactAt } : {}), ...(runner.contextDetail ? { detail: runner.contextDetail } : {}) } } : {}), ...(runner.resident.session && runner.resident.coordinates ? { session: { model: runner.resident.coordinates.model, ...(runner.resident.coordinates.effort ? { effort: runner.resident.coordinates.effort } : {}) } } : {}), ...((() => { const failed = runner.failedBatch !== null ? runner.messages.find((message) => message.seq === runner.failedBatch) ?? runner.messages[0] : undefined; return (runner.phase === "retrying" || runner.phase === "error") && failed ? { failedMessage: { seq: failed.seq, code: runner.reason ?? "turn_failed" } } : {}; })()) });
  const publish = (runner: Runner) => {
    const totals = deps.store.read(runner.commodoreId)?.run ?? EMPTY_RUN_TOTALS;
    deps.emit({ op: "run", commodoreId: runner.commodoreId, theaterIds: deps.theaterIds(runner.commodoreId), run: { ...statusOf(runner), totals } });
  };
  const setPhase = (runner: Runner, phase: Phase, reason?: string) => {
    runner.phase = phase;
    // 계열·턴 귀속은 도는 턴의 것 — 턴을 벗어나면 지우고 쉼으로 방송한다.
    runner.step = null;
    if (phase !== "turn") runner.currentTurn = null;
    runner.reason = reason;
    publish(runner);
  };
  const record = (runner: Runner, entry: Parameters<CommodoreStore["transcriptAppend"]>[1]) => {
    try { deps.store.transcriptAppend(runner.commodoreId, entry); }
    catch (error) { console.warn(`[objectives] commodore log failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  /** 제독 위임을 하던 턴의 실패는 그 위임의 줄이다. 사람의 대화에는 까닭 모를 오류로 서지 않는다. */
  const delegationOf = (runner: Runner) => runner.turnDelegation ? { admiralDelegationId: runner.turnDelegation.id } : {};
  /**
   * CLI 원인(없음·미로그인)으로 끝난 턴 — 보낸 말은 「보내지 못함」으로 남기고 재시도 타이머를 세우지 않는다.
   * 기록 순서는 말 → undelivered(숨김) → error(카드)라 화면이 실패한 말풍선 아래에서 원인을 읽는다.
   */
  const settleCliFailure = (runner: Runner, code: string, detail: string | undefined, seqs: readonly number[]) => {
    runner.resident.resetRetry();
    runner.nextWakeAt = undefined;
    for (let at = 0; at < seqs.length; at += MAX_TRANSCRIPT_PAGE) record(runner, { kind: "undelivered", seqs: seqs.slice(at, at + MAX_TRANSCRIPT_PAGE) });
    for (const seq of seqs) runner.cliUndelivered.add(seq);
    record(runner, { kind: "error", ...delegationOf(runner), code, ...(detail ? { detail } : {}) });
    setPhase(runner, "error", code);
  };
  const clearCoalesce = (runner: Runner) => {
    const timer = runner.coalesce;
    if (timer) clearTimeout(timer);
    runner.coalesce = null;
  };
  const schedule = (runner: Runner, delayMs: number, run: () => void) => {
    clearCoalesce(runner);
    const timer = setTimeout(() => { runner.coalesce = null; if (!runner.stopping && !disposed) run(); }, Math.max(0, delayMs));
    timer.unref?.();
    runner.coalesce = timer;
  };

  /** 사람 답을 기다리거나 사령관이 아직 읽지 않은 질문이 있으면 유휴 회수를 막는다(실패 시 fail-closed). */
  const hasOpenAsks = (commodoreId: string): boolean => {
    try {
      const asks = deps.store.read(commodoreId)?.asks ?? [];
      return asks.some((ask) => !ask.settled || (ask.settled.outcome === "answered" && ask.readAt === undefined));
    } catch {
      return true;
    }
  };
  const scheduleIdleReclaim = (runner: Runner) => runner.resident.scheduleIdle({
    eligible: () => !disposed && isRunnerIdle(runner.commodoreId) && !runner.coalesce
      && !tfWaits.has(runner.commodoreId) && !hasOpenAsks(runner.commodoreId),
    defer: () => consolidator.isRunning(runner.commodoreId),
    reclaimed: () => publish(runner),
  });

  /**
   * 실패한 사람 메시지 한 건을 큐에서 격리한다 — 다시 보내도 성공할 수 없거나, 새 세션에서도 같은 배치가 실패했다.
   * 첨부 보관은 거두고 기록에 사유를 남기지만 사람 말풍선은 지우지 않는다(화면이 「전달되지 않음 · 처리 불가」를 단다).
   * 같은 배치의 나머지 메시지는 큐에 남아 다음 턴이 읽는다.
   */
  function isolateMessage(runner: Runner, message: QueuedMessage, code: string, detail?: string): void {
    const at = runner.messages.findIndex((queued) => queued.seq === message.seq);
    if (at >= 0) runner.messages.splice(at, 1);
    releaseMessages(runner, [message]);
    runner.cliUndelivered.delete(message.seq);
    if (message.messageId) { try { deps.store.images.trim(runner.commodoreId); } catch { /* 다음 정리가 다시 거둔다. */ } }
    record(runner, { kind: "skipped", ...skippedOf(message), seqs: [message.seq], code, ...(detail ? { detail } : {}) });
    // 격리는 실패 재시도가 아니다 — 다음 시도를 다시 재우지 않는다.
    runner.resident.resetRetry();
    runner.failedBatch = null;
    runner.nextWakeAt = undefined;
    // 격리한 말이 이 턴의 유일한 입력이었으면 빈 깨움을 남기지 않는다.
    if (!runner.messages.length) runner.pending.delete("message");
    setPhase(runner, "idle");
    if (!runner.messages.length) { scheduleRoutines(runner); scheduleIdleReclaim(runner); return; }
    // 뒤에 남은 정상 메시지는 재시도 간격을 기다리지 않고 곧바로 다음 턴이 읽는다.
    wake(runner, "message");
    if (runner.resident.inflight) { runner.immediateNext = true; return; }
    schedule(runner, 0, () => { void runTurn(runner); });
  }

  /**
   * TaskForce 깨움 묶음 — 사람 발언은 조용해질 때까지(새 발언이 재대기, 최대 30초), 사령관 발언은 같이 깬
   * 성원의 판단이 끝날 때까지(최대 90초) 모은다. 다른 이유가 함께 있으면 기본 묶음 시간을 쓴다.
   */
  const tfWaits = new Map<string, { kind: "person" | "commodore"; first: number; last: number; blockers: Map<string, Set<string>> }>();
  const taskforceWait = (runner: Runner) => pendingSize(runner) === 1 && runner.pending.has("taskforce") ? tfWaits.get(runner.commodoreId) : undefined;
  // 한 턴은 여러 TF를 함께 처리한다. 실제로 턴 시작을 미룬 동료의 대기만 따라간다.
  // 진행 중인 동료에게 쌓인 다음 턴의 지목이나 사람 발언 묶음은 지금의 대기가 아니다.
  const waitsForTurn = (member: string, target: string): boolean => {
    const pending = new Set([member]);
    for (const id of pending) {
      if (id === target) return true;
      const peer = runners.get(id);
      if (!peer?.coalesce || peer.resident.inflight) continue;
      const wait = taskforceWait(peer);
      if (wait?.kind !== "commodore") continue;
      for (const [taskforceId, blockers] of wait.blockers) {
        const judging = tfJudging.get(taskforceId);
        for (const blocker of blockers) if (judging?.get(blocker)?.blocksPeers) pending.add(blocker);
      }
    }
    return false;
  };
  const coalesceDelay = (runner: Runner): number => {
    const wait = taskforceWait(runner);
    if (!wait) return COALESCE_MS;
    const t = now();
    if (wait.kind === "person") return Math.max(0, Math.min(wait.last + TF_PERSON_QUIET_MS, wait.first + TF_PERSON_MAX_MS) - t);
    const due = wait.first + TF_COMMODORE_MAX_MS - t;
    let judging = false;
    // 재지목이나 앞선 턴 종료로 누적된 대기가 순환할 때, 나를 기다리는 동료만 제외한다.
    for (const [taskforceId, members] of wait.blockers) {
      for (const member of members) {
        if (!tfJudging.get(taskforceId)?.get(member)?.blocksPeers) continue;
        if (waitsForTurn(member, runner.commodoreId)) members.delete(member);
        else judging = true;
      }
    }
    if (!judging) return Math.max(0, wait.last + COALESCE_MS - t);
    return Math.max(0, Math.min(due, TF_COMMODORE_POLL_MS));
  };
  const scheduleTurn = (runner: Runner) => schedule(runner, coalesceDelay(runner), () => {
    // 기다릴 이유가 남았으면(판단 중인 성원·새 사람 발언) 다시 잰다.
    if (!runner.resident.inflight && taskforceWait(runner) && coalesceDelay(runner) > 0) { scheduleTurn(runner); return; }
    void runTurn(runner);
  });

  /** 이유를 모은다 — 턴이 돌고 있으면 끝난 뒤, 아니면 잠깐 뒤 한 턴. 수는 절대값이 덮고 `bump` 는 누적한다. */
  const wake = (runner: Runner, code: WakeCode, input: { readonly objectiveId?: string; readonly count?: number; readonly bump?: boolean; readonly detail?: string; readonly detailId?: string; readonly tf?: { readonly kind: "person" | "commodore"; readonly taskforceId: string; readonly blockers: ReadonlySet<string> } } = {}) => {
    if (runner.stopping) return;
    if (!canRun(runner.commodoreId)) return;
    // 사람·보드·루틴·TF가 최우선이다 — 유휴 메모리 정리와 유휴 회수 타이머를 즉시 걷는다.
    consolidator.cancel(runner.commodoreId);
    runner.resident.cancelIdle();
    if (input.tf) {
      const t = now();
      const wait = tfWaits.get(runner.commodoreId) ?? { kind: input.tf.kind, first: t, last: t, blockers: new Map<string, Set<string>>() };
      // 사람 발언이 한 번이라도 있으면 사람 묶음이다.
      if (input.tf.kind === "person") wait.kind = "person";
      wait.last = t;
      const blockers = wait.blockers.get(input.tf.taskforceId) ?? new Set<string>();
      for (const member of input.tf.blockers) blockers.add(member);
      wait.blockers.set(input.tf.taskforceId, blockers);
      tfWaits.set(runner.commodoreId, wait);
    }
    const queue = input.objectiveId ? boardQueue(runner, input.objectiveId) : runner.pending;
    const existing = queue.get(code);
    const reason: PendingReason = existing ?? { details: [] };
    if (input.bump) reason.count = (reason.count ?? 0) + 1;
    else if (input.count !== undefined) reason.count = input.count;
    if (input.detail && !reason.details.includes(input.detail)) reason.details.push(input.detail);
    if (input.objectiveId && input.detail) {
      const ids = reason.ids ??= new Map();
      ids.set(input.objectiveId, [...(ids.get(input.objectiveId) ?? []), input.detailId ?? input.detail]);
    }
    if (!existing) queue.set(code, reason);
    if (runner.resident.inflight) { runner.queryWakePending = true; return; }
    if (runner.phase === "retrying" || runner.phase === "error") {
      // 예약 재시도가 살아 있을 때만(CLI 실패는 타이머가 없어 사람이 Retry 해야 한다) routine·mail은 예약 재시도를 기다리지 않고 지금 턴을 연다. 나머지는 예약 재시도에 합친다.
      if ((code === "routine" || code === "mail") && runner.resident.retrying) { runner.resident.cancelRetry(); runner.nextWakeAt = undefined; clearCoalesce(runner); void runTurn(runner); }
      return;
    }
    // 사람 메시지가 이미 기다리면 그 턴에 보고를 얹고, 묶음 타이머를 처음부터 다시 돌리지 않는다.
    if (code === "settled" && runner.coalesce && runner.messages.length) return;
    scheduleTurn(runner);
  };

  const scheduleRoutines = (runner: Runner) => {
    if (runner.stopping || !canRun(runner.commodoreId)) {
      runner.routineScheduler.cancel();
      return;
    }
    const routines = deps.store.read(runner.commodoreId)?.routines ?? [];
    const nextAt = runner.routineScheduler.schedule(routines, {
      now,
      unref: true,
      onTimer: (at) => {
        if (runner.stopping || disposed) return;
        if (at > now()) { scheduleRoutines(runner); return; }
        wake(runner, "routine");
      },
    });
    if (!runner.resident.retrying) runner.nextWakeAt = nextAt;
    publish(runner);
  };

  const scheduleRetry = (
    runner: Runner,
    code: string,
    detail?: string,
  ) => {
    if (!canRun(runner.commodoreId)) {
      runner.nextWakeAt = undefined;
      record(runner, { kind: "error", ...delegationOf(runner), code, ...(detail ? { detail } : {}) });
      setPhase(runner, "error", code);
      return;
    }
    const { at, steady } = runner.resident.retry(() => {
      runner.nextWakeAt = undefined;
      if (!runner.stopping && !disposed) void runTurn(runner);
    });
    runner.nextWakeAt = at;
    record(runner, { kind: "error", ...delegationOf(runner), code, ...(detail ? { detail } : {}), retryAt: at });
    setPhase(runner, steady ? "error" : "retrying", code);
  };

  const openSession = async (runner: Runner, event: SessionOpen, privateTurn = false): Promise<CommodoreSession> => {
    const cwd = deps.cwd(runner.commodoreId);
    if (!cwd) throw new Error("commodore_unavailable");
    const coordinates = resolveCoordinates(runner.commodoreId);
    const language = resolveLanguage(runner.commodoreId);
    const voice = deps.voiceOf?.(runner.commodoreId) ?? null;
    // Agent SDK의 내장 CLI는 Claude 별칭을 자기 버전의 표로 푼다 — 설치된 Claude Code가 띄우는 지휘관과 다른 모델로
    // 서지 않게, 사령관은 설치 CLI가 푸는 정식 id로 연다. 회전 판정은 별칭 좌표로 한다(고정 id는 이 세션의 것이다).
    const model = await deps.models?.pinClaudeVersion?.(coordinates.model).catch(() => coordinates.model) ?? coordinates.model;
    // 문맥이 길어져도 세션을 바꾸지 않는다 — 상한을 넘는 창은 상한 지점에서, 그 이하는 모델 기본 정책으로 같은 세션이 압축해 이어 간다.
    const compactAt = commodoreCompactAt(coordinates.contextWindow);
    const accountRevision = deps.accountRevision?.(coordinates.model) ?? 0;
    const taskforce = deps.taskforce;
    const taskforceRefs = taskforce
      ? createTaskforceRefRegistry({ commodoreId: runner.commodoreId, store: aliases, taskforce, counters: taskforceCountersFor(runner.commodoreId) })
      : undefined;
    /** 끊긴 동안 한 말도 한 말이다. 침묵으로 적지 않고, 이 턴의 보드 쓰기를 그 말에 잇는다. */
    const noteQueued = (taskforceId: string, posted: RoomPosted) => {
      if (!("queued" in posted)) return;
      if (runner.phase === "turn" && !runner.queryActive) runner.tfPosts.push({ taskforceId, seq: 0, after: posted.after });
      recordTfOutcome(taskforceId, runner.commodoreId, "spoke", runner.tfJudgedSeqs?.get(taskforceId)?.at(-1));
    };
    const session: CommodoreSession = createCommodoreSession({
      commodoreId: runner.commodoreId, cwd, theaterLabel: deps.store.read(runner.commodoreId)?.alias ?? "Commodore", language, ...(voice ? { voice } : {}), theaterRoot: cwd, theaters: () => deps.theaterIds(runner.commodoreId).map((theaterId) => { const theater = deps.theater(runner.commodoreId, theaterId); return { theaterId, label: theater?.label ?? theaterId, root: theater?.root ?? null }; }), agent: deps.agent, store: deps.store, coordinates: { model, ...(coordinates.effort ? { effort: coordinates.effort } : {}), ...(compactAt === null ? {} : { compactAt }), ...(coordinates.speed ? { speed: coordinates.speed } : {}) },
      boardTools: boardTools(runner, taskforceRefs), now,
      ...(deps.modelTools ? { modelTools: deps.modelTools } : {}),
      onOpenUIFeedback: (note) => { runner.openUIFeedback = note ?? undefined; },
      ...(deps.plugins ? { plugins: () => deps.plugins!() } : {}),
      ...(deps.proposals ? { proposals: deps.proposals(runner.commodoreId) } : {}),
      requestMemoryConsolidation: () => consolidator.requestManual(runner.commodoreId),
      ...(taskforce ? { taskforce: {
        list: () => { if ("isFar" in taskforce) taskforce.assertReachable(runner.commodoreId); return taskforce.list(); },
        read: (id) => {
          const state = taskforce.read(id);
          if (!state && "isFar" in taskforce) taskforce.assertReachable(runner.commodoreId, id);
          return state;
        },
        readLedger: taskforce.readLedger,
        append: (id, input) => {
          // 표시용 추정은 이 세션이 실제로 받은 단일 항목에만 한정한다. replyTo는 다음 깨움의 인용을 바꾼다.
          const targets = runner.resident.session === session ? runner.tfJudgedSeqs?.get(id) : undefined;
          const said = input.replyTo === undefined && targets?.length === 1
            ? { ...input, respondingTo: targets[0]! } : input;
          if (!("isFar" in taskforce)) return taskforce.append(id, said);
          const posted = taskforce.append(id, said);
          return posted instanceof Promise ? posted.then((result) => { noteQueued(id, result); return result; }) : (noteQueued(id, posted), posted);
        },
      } } : {}),
      ...(taskforceRefs ? { taskforceRefs } : {}),
      objective: (objectiveId) => { const objective = deps.board()?.objective(runner.commodoreId, objectiveId); return objective && !objective.removed ? objective : null; },
      onLive: (live) => deps.emit({ op: "live", commodoreId: runner.commodoreId, theaterIds: deps.theaterIds(runner.commodoreId), live }),
      onStep: (step) => {
        // 도는 턴의 계열만 `run`에 싣는다 — 늦게 닿은 보고가 쉼을 덮지 않게. 바뀌었을 때만 방송한다.
        if (runner.phase !== "turn" || runner.step === step) return;
        runner.step = step;
        publish(runner);
      },
      onInput: ({ id, state }) => {
        const message = runner.resident.takeInput(id);
        if (!message) return;
        if (state === "started") {
          runner.turnMessages = [...runner.turnMessages, message];
          if (runner.phase === "turn" && runner.currentTurn) {
            const nextSource: CommodoreTurnSource = runner.currentTurn.source === "wake" ? "mixed" : runner.currentTurn.source;
            const nextThreadObjectiveId = runner.currentTurn.threadObjectiveId && message.threadObjectiveId && runner.currentTurn.threadObjectiveId === message.threadObjectiveId
              ? runner.currentTurn.threadObjectiveId
              : undefined;
            const nextObjectiveIds = message.threadObjectiveId
              ? [...new Set([...(runner.currentTurn.objectiveIds ?? []), message.threadObjectiveId])].slice(0, MAX_SCOPE_ITEMS)
              : runner.currentTurn.objectiveIds;
            const nextTurn: CommodoreRunTurn = {
              turnId: runner.currentTurn.turnId,
              source: nextSource,
              ...(nextThreadObjectiveId ? { threadObjectiveId: nextThreadObjectiveId } : {}),
              ...(nextObjectiveIds?.length ? { objectiveIds: nextObjectiveIds } : {}),
            };
            if (
              nextTurn.source !== runner.currentTurn.source
              || nextTurn.threadObjectiveId !== runner.currentTurn.threadObjectiveId
              || (nextTurn.objectiveIds?.length ?? 0) !== (runner.currentTurn.objectiveIds?.length ?? 0)
            ) {
              runner.currentTurn = nextTurn;
              publish(runner);
            }
          }
          record(runner, { kind: "delivered", seqs: [message.seq] }); return;
        }
        // 모델에 닿지 못했다 — 받은 순서대로 대기열에 돌려놓는다. 끄는 중이면 stop() 이 「전달되지 않음」으로 남긴다.
        const at = runner.messages.findIndex((queued) => queued.seq > message.seq);
        runner.messages.splice(at < 0 ? runner.messages.length : at, 0, message);
        wake(runner, "message");
      },
      onBackgroundTasks: (active) => {
        if (runner.resident.session !== session || runner.stopping || disposed) return;
        if (active) runner.resident.cancelIdle();
        else scheduleIdleReclaim(runner);
      },
      isDelegationRecalled: (delegationId) => runner.recalledDelegations.has(delegationId),
      onRuntimeTurn: (runtimeEvent) => {
        if (runtimeEvent.phase === "ended") {
          if (runner.runtimeTurnSession !== session) return;
          const finish = runner.runtimeTurnRelease;
          const active = runner.runtimeTurnSession ?? session;
          runner.runtimeTurnActive = false;
          runner.runtimeTurnDone = null;
          runner.runtimeTurnRelease = null;
          runner.runtimeTurnSession = null;
          if (!runtimeEvent.blocked && !runner.stopping && !disposed) {
            noteOutcome(runner, runtimeEvent.outcome);
            if (!runtimeEvent.resumingPrimary && runtimeEvent.outcome.outcome === "error") {
              runner.resident.failed(runtimeEvent.outcome.error ?? "turn_failed", runtimeEvent.outcome.compactionFailed);
            }
          }
          if (!active.isAlive()) {
            if (runner.resident.session === active) void runner.resident.close();
            runner.resident.rotateNext ??= "replaced";
          }
          refreshContextDetail(runner);
          if (runtimeEvent.resumingPrimary) {
            runner.turnDelegation = runner.savedPrimaryTurnDelegation;
            runner.currentTurn = runner.savedPrimaryCurrentTurn;
            runner.savedPrimaryTurnDelegation = null;
            runner.savedPrimaryCurrentTurn = null;
            finish?.();
            return;
          }
          if (!runner.stopping && !disposed) {
            setPhase(runner, "idle");
            scheduleRoutines(runner);
          }
          finish?.();
          return;
        }
        if (runner.resident.session !== session || disposed) return { blocked: true as const };
        const blocked = runner.stopping || runtimeEvent.recalled === true || (!!runtimeEvent.admiralDelegationId && runner.recalledDelegations.has(runtimeEvent.admiralDelegationId));
        consolidator.cancel(runner.commodoreId);
        runner.resident.cancelIdle();
        runner.resident.cancelRetry();
        runner.nextWakeAt = undefined;
        if (runtimeEvent.preemptingPrimary) {
          runner.savedPrimaryTurnDelegation = runner.turnDelegation;
          runner.savedPrimaryCurrentTurn = runner.currentTurn;
          runner.runtimeTurnActive = true;
          runner.runtimeTurnDone = null;
          runner.runtimeTurnRelease = null;
          runner.runtimeTurnSession = session;
          runner.turnDelegation = runtimeEvent.admiralDelegationId ? { id: runtimeEvent.admiralDelegationId, recalled: blocked } : null;
          runner.currentTurn = { turnId: runtimeEvent.turnId, source: runtimeEvent.source };
          setPhase(runner, "turn");
          return blocked ? { blocked: true as const } : undefined;
        }
        let release!: () => void;
        const done = new Promise<void>((resolve) => { release = resolve; });
        runner.runtimeTurnActive = true;
        runner.runtimeTurnDone = done;
        runner.runtimeTurnRelease = release;
        runner.runtimeTurnSession = session;
        runner.turnDelegation = runtimeEvent.admiralDelegationId ? { id: runtimeEvent.admiralDelegationId, recalled: blocked } : null;
        runner.currentTurn = { turnId: runtimeEvent.turnId, source: runtimeEvent.source };
        setPhase(runner, "turn");
        if (!runner.resident.inflight) {
          void runner.resident.drain(async () => { await done; }, () => afterRuntimeTurn(runner));
        }
        return blocked ? { blocked: true as const } : undefined;
      },
      onSessionEnded: () => {
        if (runner.resident.session !== session || runner.stopping || disposed) return;
        runner.resident.rotateNext ??= "replaced";
        if (!runner.resident.inflight) void runner.resident.close();
      },
      ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}),
    });
    try {
      await session.start();
    } catch (error) {
      taskforceRefs?.dispose();
      throw error;
    }
    runner.resident.opened(session, { model: coordinates.model, effort: coordinates.effort, speed: coordinates.speed?.speed, language, accountRevision });
    runner.sessionFirstTurn = true;
    runner.replacementSummary = runner.recentActions.length ? runner.recentActions.slice(-RECENT_ACTIONS) : undefined;
    runner.errandsUnseen = true;
    runner.contextWindow = coordinates.contextWindow;
    // 미터 표시 — 덮지 않은 창(null)은 모델 기본 지점(창 − 33k)을 보여준다. 카탈로그 모델은 첫 턴 사용량이 실제 지점으로 바로잡는다.
    runner.compactAt = compactAt ?? coordinates.contextWindow - CLAUDE_AUTO_COMPACT_RESERVE;
    runner.lastInputTokens = 0;
    runner.contextDetail = null;
    // 세션을 열 때마다 새 대화다.
    deps.store.addRunTotals(runner.commodoreId, { session: 1 });
    if (!privateTurn) record(runner, { kind: "session", event, ...(coordinates.fallback ? { reason: coordinates.fallback } : {}), model: coordinates.model, ...(coordinates.effort ? { effort: coordinates.effort } : {}) });
    if (coordinates.fallback) console.warn(`[objectives] commodore ${coordinates.fallback}`);
    return session;
  };

  /** 저장 실패가 턴이나 중지를 막지 않는다. */
  const holdErrands = (commodoreId: string, held: boolean) => {
    try { deps.store.errandsHold(commodoreId, held); }
    catch (error) { console.warn(`[objectives] commodore errand hold failed: ${error instanceof Error ? error.message : String(error)}`); }
  };

  const firstTurnSummary = (runner: Runner) => {
    const summary = runner.replacementSummary;
    runner.replacementSummary = undefined;
    const errands = runner.errandsUnseen ? deps.store.read(runner.commodoreId)?.errands : undefined;
    runner.errandsUnseen = false;
    return { ...(summary ? { replacementSummary: summary } : {}), ...(errands?.length ? { errands } : {}) };
  };

  /**
   * TaskForce 판단 상태 — 휘발성이다. 판단 중인 성원 집합과 성원별 마지막 결과(spoke/silent)를
   * TF마다 들고, 바뀔 때마다 `taskforce-judging` 사건으로 방송한다. 재시작하면 읽지 않은
   * 원장에서 판단 중만 다시 세운다(결과는 비어 있을 수 있다).
   */
  // 성원별 마지막 지목 seq를 보관해, 앞선 턴이 끝나도 그 뒤에 온 지목은 대기에 남긴다.
  const tfJudging = new Map<string, Map<string, { seq: number; reviewing: boolean; blocksPeers: boolean }>>();
  const tfOutcomes = new Map<string, Map<string, { readonly outcome: "spoke" | "silent" | "failed"; readonly at: number }>>();
  const tfSnapshot = (taskforceId: string): TaskforceJudgingStatus => {
    const pending = tfJudging.get(taskforceId);
    const judging = [...(pending?.keys() ?? [])].sort();
    return {
      taskforceId, judging,
      reviewing: judging.filter((member) => pending?.get(member)?.reviewing),
      outcomes: Object.fromEntries(tfOutcomes.get(taskforceId) ?? new Map()),
      at: now(),
    };
  };
  const emitTf = (event: TaskforceEvent) => {
    try { deps.onTaskforceEvent?.(event); }
    catch (error) { console.warn(`[objectives] taskforce event failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  const isTfMember = (taskforceId: string, commodoreId: string): boolean => {
    if (!deps.taskforce) return false;
    try { return deps.taskforce.read(taskforceId)?.members.includes(commodoreId) === true; }
    catch { return false; }
  };
  const publishTfJudging = (taskforceId: string) => {
    const snapshot = tfSnapshot(taskforceId);
    emitTf({ ...snapshot, op: "taskforce-judging" });
    try { deps.taskforce?.saveJudging(taskforceId, snapshot); }
    catch (error) { console.warn(`[objectives] taskforce judging persist failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  /** 함대 콘솔의 방에서 다른 콘솔에 사는 성원. 그 판단은 그쪽이 알려 준다. */
  const judgedElsewhere = (taskforceId: string, member: string): boolean =>
    !!deps.taskforce && "isFar" in deps.taskforce && deps.taskforce.isFar(taskforceId) && deps.store.read(member) === null;
  const judgingAdd = (taskforceId: string, member: string, seq: number, reviewing = false) => {
    if (!isTfMember(taskforceId, member) || judgedElsewhere(taskforceId, member)) return;
    let members = tfJudging.get(taskforceId);
    if (!members) { members = new Map(); tfJudging.set(taskforceId, members); }
    const current = members.get(member);
    if (current && (current.seq > seq || (current.seq === seq && (current.reviewing || !reviewing)))) return;
    members.set(member, { seq, reviewing, blocksPeers: current?.seq === seq ? current.blocksPeers : deps.farCommodore?.(member)?.live !== false });
    tfOutcomes.get(taskforceId)?.delete(member);
    publishTfJudging(taskforceId);
  };
  /** 판단 항목이 비어 판단이 끝난 성원 — 결과 없이 판단 중에서만 뺀다(빈 깨움 정리). */
  const judgingDropQuiet = (taskforceId: string, member: string) => {
    if (tfJudging.get(taskforceId)?.delete(member)) publishTfJudging(taskforceId);
  };
  const recordTfOutcome = (taskforceId: string, member: string, outcome: "spoke" | "silent" | "failed", through: number | undefined) => {
    if (judgedElsewhere(taskforceId, member)) return;
    if (!isTfMember(taskforceId, member)) { judgingDropQuiet(taskforceId, member); return; }
    const members = tfJudging.get(taskforceId);
    const current = members?.get(member);
    if (current && current.seq > (through ?? 0)) {
      // 앞선 판단을 기다리던 동료는 이제 진행할 수 있다. 다음 지목은 화면에만 대기로 남긴다.
      if (outcome !== "failed") current.blocksPeers = false;
      return;
    }
    // 실패·취소된 항목은 재시도에 남긴다. 새 지목이나 다음 실행이 실패 표시를 걷는다.
    if (outcome === "failed" && current) current.reviewing = false;
    else members?.delete(member);
    let outcomes = tfOutcomes.get(taskforceId);
    if (!outcomes) { outcomes = new Map(); tfOutcomes.set(taskforceId, outcomes); }
    outcomes.set(member, { outcome, at: now() });
    publishTfJudging(taskforceId);
  };
  /** 성원에서 빠진 사령관은 판단 중·결과·동료 대기 blocker에서 즉시 걷는다. */
  const pruneTfJudging = (taskforceId: string, members: readonly string[]) => {
    const allowed = new Set(members);
    const set = tfJudging.get(taskforceId);
    const outcomes = tfOutcomes.get(taskforceId);
    const dropped: string[] = [];
    let changed = false;
    if (set) {
      for (const member of [...set.keys()]) {
        if (!allowed.has(member)) { set.delete(member); dropped.push(member); changed = true; }
      }
    }
    if (outcomes) {
      for (const member of [...outcomes.keys()]) {
        if (!allowed.has(member)) { outcomes.delete(member); changed = true; }
      }
    }
    for (const wait of tfWaits.values()) {
      const blockers = wait.blockers.get(taskforceId);
      if (blockers) for (const member of [...blockers]) if (!allowed.has(member)) blockers.delete(member);
    }
    for (const member of dropped) {
      tfWaits.get(member)?.blockers.delete(taskforceId);
      const runner = runners.get(member);
      if (runner && !runner.resident.inflight && runner.pending.has("taskforce") && !tfWakeable(member)) {
        runner.pending.delete("taskforce");
        tfWaits.delete(member);
        if (!pendingSize(runner)) { clearCoalesce(runner); scheduleIdleReclaim(runner); }
      }
    }
    if (changed) publishTfJudging(taskforceId);
  };

  /** 속한 TF — 판단 블록과 재기동 재실음의 범위다. */
  const memberTaskforces = (commodoreId: string): readonly { readonly id: string; readonly name: string; readonly topic: string; readonly members: readonly string[] }[] => {
    if (!deps.taskforce) return [];
    try { return deps.taskforce.list().filter((tf) => tf.members.includes(commodoreId)); }
    catch { return []; }
  };

  /** 방의 동료는 다른 머신에 살 수 있다. */
  const aliases = { read: (id: string) => deps.store.read(id) ?? deps.farCommodore?.(id) ?? null };
  const tfAliasOf = (id: string): string => aliases.read(id)?.alias ?? id;
  const readJudging = (taskforceId: string, members?: ReadonlySet<string>): RoomJudgings => {
    const rows: Record<string, RoomJudging> = {};
    for (const [member, outcome] of tfOutcomes.get(taskforceId) ?? []) if (!members || members.has(member)) rows[member] = { outcome };
    for (const [member, row] of tfJudging.get(taskforceId) ?? []) if (!members || members.has(member)) rows[member] = { ...rows[member], ...row };
    return rows;
  };
  /** 다른 머신이 알려 준 판단. `known` 뒤에 온 지목은 그 머신이 아직 모르므로 남긴다. */
  const reportJudging = (taskforceId: string, members: Iterable<string>, judging: RoomJudgings, known: number) => {
    const before = JSON.stringify(readJudging(taskforceId));
    const rows = tfJudging.get(taskforceId) ?? new Map<string, { seq: number; reviewing: boolean; blocksPeers: boolean }>();
    tfJudging.set(taskforceId, rows);
    const outcomes = tfOutcomes.get(taskforceId) ?? new Map<string, NonNullable<RoomJudging["outcome"]>>();
    tfOutcomes.set(taskforceId, outcomes);
    for (const member of members) {
      const current = rows.get(member);
      const { seq, reviewing = false, blocksPeers = false, outcome } = judging[member] ?? {};
      if (current && current.seq > known) { current.blocksPeers &&= known >= 0; continue; }
      if (seq !== undefined) rows.set(member, { seq, reviewing, blocksPeers });
      else rows.delete(member);
      if (outcome) outcomes.set(member, outcome);
      else outcomes.delete(member);
    }
    if (JSON.stringify(readJudging(taskforceId)) !== before) publishTfJudging(taskforceId);
  };

  /** 같은 턴의 성공한 보드 쓰기 — 단건 `objectiveId`와 다건 `archived`/`restored`를 모두 모은다. 새 쪽부터 걷는다. */
  const collectTurnBoardWrites = (commodoreId: string, afterSeq: number): TaskforceAction[] => {
    const writes: TaskforceAction[] = [];
    let before: number | undefined;
    for (;;) {
      let page;
      try { page = deps.store.transcriptRead(commodoreId, { limit: MAX_TRANSCRIPT_PAGE, ...(before === undefined ? {} : { before }) }); }
      catch { break; }
      let done = false;
      for (const entry of [...page.entries].reverse()) {
        if (entry.seq <= afterSeq) { done = true; break; }
        if (entry.kind !== "tool" || !entry.action || entry.ok === false || !BOARD_WRITE_TOOL_NAMES.has(entry.name)) continue;
        if ((entry.action === "archive" || entry.action === "remove") && entry.archived?.length) {
          if (entry.deletedCount && entry.objectiveId) {
            writes.push({ kind: "remove", objectiveId: entry.objectiveId, title: entry.title ?? "" });
          }
          for (const item of [...entry.archived].reverse()) {
            writes.push({ kind: "archive", objectiveId: item.id, title: item.title });
          }
          continue;
        }
        if (entry.action === "restore" && entry.restored?.length) {
          for (const item of [...entry.restored].reverse()) {
            writes.push({ kind: "restore", objectiveId: item.id, title: item.title });
          }
          continue;
        }
        if (entry.objectiveId) {
          writes.push({ kind: entry.action, objectiveId: entry.objectiveId, title: entry.title ?? "" });
        }
      }
      if (done || !page.hasMore || !page.entries.length) break;
      before = page.entries[0]!.seq;
    }
    return writes.reverse();
  };

  /**
   * 자기 발언·렌더용 보드 묶음만으로는 깨우지 않는다.
   * 사람 발언은 지목이 없으면 전원, 있으면 지목된 성원만 깨운다.
   * 사령관 발언은 지목(to)된 성원만 깨운다 — 빈 지목(to: "none")은 아무도 깨우지 않는다.
   * 읽음 커서가 0인 옛 방에서도 시스템 항목은 판단 대상이 아니다.
   */
  const tfNeedsJudgment = (entry: TaskforceLedgerEntry, commodoreId: string): boolean => {
    if (entry.speaker.kind === "system") return false;
    if (entry.deferred || (entry.actions?.length && !entry.text)) return false;
    if (entry.speaker.kind === "person" || entry.speaker.kind === "admiral") return !entry.mentions.length || entry.mentions.includes(commodoreId);
    const speakerId = entry.speaker.commodoreId;
    if (speakerId === commodoreId) return false;
    const mentioned = entry.mentions.filter((id) => id !== speakerId);
    return mentioned.includes(commodoreId);
  };

  /** 재기동 재실음 — 읽지 않은 TF 원장이 있으면 판단으로 깨운다. 기록 위치(readSeq)가 남아 판단은 겹치지 않는다. */
  const requeueTaskforce = (runner: Runner) => {
    if (!deps.taskforce) return;
    let wakeable = false;
    for (const tf of memberTaskforces(runner.commodoreId)) {
      let state: TaskforceState | null = null;
      let last: TaskforceLedgerEntry | undefined;
      try { state = deps.taskforce.read(tf.id); last = deps.taskforce.pending(tf.id, runner.commodoreId).findLast((entry) => tfNeedsJudgment(entry, runner.commodoreId)); } catch { continue; }
      // 연쇄 제한으로 멈춘 TF의 남은 말은 깨우지 않는다 — 사람의 말·continue가 열 때까지 판단하지 않는다.
      if (!state || state.chain.paused || !last) continue;
      judgingAdd(tf.id, runner.commodoreId, last.seq);
      wakeable = true;
    }
    if (wakeable) wake(runner, "taskforce");
  };

  /** 판단으로 깨울 TF — 연쇄 제한으로 멈추지 않았으며 읽지 않은 원장이 있다. */
  const tfWakeable = (commodoreId: string): boolean => {
    if (!deps.taskforce) return false;
    for (const tf of memberTaskforces(commodoreId)) {
      try {
        const state = deps.taskforce.read(tf.id);
        if (!state || state.chain.paused) continue;
        if (deps.taskforce.pending(tf.id, commodoreId).some((entry) => tfNeedsJudgment(entry, commodoreId))) return true;
      } catch { continue; }
    }
    return false;
  };

  /** TF 입력을 세션 교체 전에 준비한다 — 이미지도 1:1 메시지와 같은 턴·세션 예산에 센다. */
  const prepareTaskforceTurn = (commodoreId: string, mailChars: number, messageImageBytes: number, isolated = false) => {
    // 나에게 온 발언과 그 발언이 답한 원문(replyTo)만 전문으로 싣고, 나머지 새 발언은 건수와 원장 검색 안내 한 줄로 싣는다.
    // 이미지 예산으로 세션 교체가 정해진 뒤, 새 세션 첫 턴에만 읽은 이력을 덧붙인다.
    // 새 말은 자르지 않고, 읽은 이력의 이미지는 다시 보내지 않는다.
    let tfChars = mailChars;
    let tfImageBytes = 0;
    let tfImageBase64Bytes = 0;
    const blocks: {
      readonly tf: { readonly id: string; readonly name: string; readonly topic: string; readonly members: readonly string[] };
      readonly paused: boolean;
      readonly watermark: number;
      readonly entries: readonly { readonly entry: TaskforceLedgerEntry; readonly imageNote: string; readonly refEntry: TaskforceLedgerEntry | null; readonly refImageNote: string }[];
      readonly omittedCount: number;
    }[] = [];
    const tfImages: NonNullable<CommodoreTurnInput["taskforceImages"]>[number][] = [];
    const tfWatermark = new Map<string, number>();
    const tfTakeSeqs = new Map<string, number[]>();
    const tfJudgedSeqs = new Map<string, number[]>();
    const tfContextSeqs = new Map<string, number[]>();
    const taskforce = isolated ? undefined : deps.taskforce;
    if (taskforce) {
      for (const tf of memberTaskforces(commodoreId)) {
        let state: TaskforceState | null = null;
        try { state = taskforce.read(tf.id); } catch { continue; }
        if (!state) continue;
        const watermark = state.readSeq[commodoreId] ?? 0;
        tfWatermark.set(tf.id, watermark);
        const entries: { readonly entry: TaskforceLedgerEntry; readonly imageNote: string; readonly refEntry: TaskforceLedgerEntry | null; readonly refImageNote: string }[] = [];
        const consumedSeqs: number[] = [];
        const judgedSeqs: number[] = [];
        const includedFullSeqs = new Set<number>();
        const loadedImageSeqs = new Set<number>();
        const omittedCandidates: TaskforceLedgerEntry[] = [];
        // 멈춤 TF는 읽은 이력만 보여 준다 — 사람의 말·continue가 열 때까지 새 판단은 하지 않는다.
        if (!state.chain.paused) {
          let pendingEntries: readonly TaskforceLedgerEntry[] = [];
          try { pendingEntries = taskforce.pending(tf.id, commodoreId); } catch { continue; }
          const pendingBySeq = new Map(pendingEntries.map((entry) => [entry.seq, entry]));
          const lookupEntry = (seq: number): TaskforceLedgerEntry | null => {
            const inPending = pendingBySeq.get(seq);
            if (inPending) return inPending;
            try {
              const page = taskforce.readLedger(tf.id, { limit: 1, before: seq + 1 });
              return page.entries.find((candidate) => candidate.seq === seq) ?? null;
            } catch { return null; }
          };
          const loadEntryImages = (entry: TaskforceLedgerEntry, throwOnMissing: boolean): { readonly images: Extract<AgentInputBlock, { type: "image" }>[]; readonly imageIds: readonly string[]; readonly bytes: number; readonly overBudget: boolean; readonly tooLarge: boolean } => {
            let entryBytes = (entry.images ?? []).reduce((bytes, image) => bytes + image.size, 0);
            if (!entry.images?.length) return { images: [], imageIds: [], bytes: 0, overBudget: false, tooLarge: false };
            if (entryBytes > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) return { images: [], imageIds: [], bytes: 0, overBudget: false, tooLarge: true };
            if (messageImageBytes + tfImageBytes + entryBytes > MAX_COMMODORE_TURN_IMAGE_BYTES) return { images: [], imageIds: [], bytes: 0, overBudget: true, tooLarge: false };
            const loaded = entry.images.flatMap((image) => {
              const found = taskforce.readImage(tf.id, entry.seq, image.id);
              if (!found) {
                if (throwOnMissing) throw new Error("attachment_not_found");
                return [];
              }
              return [{ id: image.id, ...found }];
            });
            entryBytes = loaded.reduce((bytes, image) => bytes + image.bytes.byteLength, 0);
            if (entryBytes > MAX_COMMODORE_MESSAGE_IMAGE_BYTES) return { images: [], imageIds: [], bytes: 0, overBudget: false, tooLarge: true };
            if (messageImageBytes + tfImageBytes + entryBytes > MAX_COMMODORE_TURN_IMAGE_BYTES) return { images: [], imageIds: [], bytes: 0, overBudget: true, tooLarge: false };
            const images = loaded.map((image) => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.mime, data: image.bytes.toString("base64") } }));
            const imageIds = carriesPersonImages(entry.speaker) ? loaded.map((image) => image.id) : [];
            return { images, imageIds, bytes: entryBytes, overBudget: false, tooLarge: false };
          };
          for (const entry of pendingEntries) {
            if (!tfNeedsJudgment(entry, commodoreId)) {
              if ((entry.speaker.kind === "person" || entry.speaker.kind === "admiral" || (entry.speaker.kind === "commodore" && entry.speaker.commodoreId !== commodoreId)) && entry.text.trim()) {
                omittedCandidates.push(entry);
              }
              consumedSeqs.push(entry.seq);
              continue;
            }
            const line = formatTaskforceEntryLine(entry, tfAliasOf);
            const refCandidate = entry.replyTo !== undefined && !includedFullSeqs.has(entry.replyTo) ? lookupEntry(entry.replyTo) : null;
            const refEntry = refCandidate && (refCandidate.text.trim() || refCandidate.actions?.length) ? refCandidate : null;
            const refLine = refEntry ? `  ↳ Reply context only: ${formatTaskforceEntryLine(refEntry, tfAliasOf)}` : null;
            const neededChars = line.length + (refLine ? refLine.length + 1 : 0);
            if (tfChars + neededChars > MAX_COMMODORE_TURN_MESSAGE_CHARS) break;
            const mainImg = loadEntryImages(entry, true);
            if (mainImg.overBudget) break;
            const imageNote = mainImg.tooLarge ? " (images omitted: exceeds 8 MiB message limit)" : "";
            tfChars += line.length + imageNote.length;
            tfImageBytes += mainImg.bytes;
            tfImageBase64Bytes += mainImg.images.reduce((bytes, image) => bytes + image.source.data.length, 0);
            if (mainImg.images.length) {
              loadedImageSeqs.add(entry.seq);
              tfImages.push({ taskforceId: tf.id, seq: entry.seq, ...(mainImg.imageIds.length ? { imageIds: mainImg.imageIds } : {}), images: mainImg.images });
            }
            let refImageNote = "";
            if (refEntry && refLine) {
              if (refEntry.images?.length && !loadedImageSeqs.has(refEntry.seq)) {
                const refImg = loadEntryImages(refEntry, false);
                if (refImg.tooLarge || refImg.overBudget) refImageNote = " (images omitted)";
                else if (refImg.images.length) {
                  loadedImageSeqs.add(refEntry.seq);
                  tfImageBytes += refImg.bytes;
                  tfImageBase64Bytes += refImg.images.reduce((bytes, image) => bytes + image.source.data.length, 0);
                  tfImages.push({ taskforceId: tf.id, seq: refEntry.seq, ...(refImg.imageIds.length ? { imageIds: refImg.imageIds } : {}), images: refImg.images });
                }
              }
              tfChars += refLine.length + refImageNote.length + 1;
            }
            entries.push({ entry, imageNote, refEntry, refImageNote });
            includedFullSeqs.add(entry.seq);
            if (refEntry) includedFullSeqs.add(refEntry.seq);
            consumedSeqs.push(entry.seq);
            judgedSeqs.push(entry.seq);
          }
        }
        const omittedCount = omittedCandidates.filter((entry) => !includedFullSeqs.has(entry.seq)).length;
        blocks.push({ tf, paused: state.chain.paused, watermark, entries, omittedCount });
        tfTakeSeqs.set(tf.id, consumedSeqs);
        tfJudgedSeqs.set(tf.id, judgedSeqs);
      }
    }
    const formatPrompt = (freshSession: boolean, taskforceRefs?: TaskforceRefRegistry): string[] => {
      let historyChars = 0;
      return blocks.flatMap(({ tf, paused, watermark, entries, omittedCount }) => {
        const id = tf.id;
        const historyEntries: { readonly entry: TaskforceLedgerEntry; readonly refEntry: TaskforceLedgerEntry | null }[] = [];
        // 새 세션만 TF별 최근 20항목 중 나에게 온 말과 그 replyTo만 턴 전체 8,000자 안에 싣는다. 오래된 쪽부터 버리고 경계 항목을 자른다.
        // 블록이 있을 때만 돈다 — TaskForce 저장소가 없거나 속한 TF가 없으면 블록이 비어 여기는 닿지 않는다.
        if (freshSession && deps.taskforce) try {
          const page = deps.taskforce.readLedger(id, { limit: 20, before: watermark + 1 });
          const bySeq = new Map(page.entries.map((entry) => [entry.seq, entry]));
          const reminderIncluded = new Set<number>();
          for (const entry of page.entries) {
            if (!tfNeedsJudgment(entry, commodoreId)) continue;
            let refEntry: TaskforceLedgerEntry | null = null;
            if (entry.replyTo !== undefined && !reminderIncluded.has(entry.replyTo)) {
              const found = bySeq.get(entry.replyTo)
                ?? deps.taskforce.readLedger(id, { limit: 1, before: entry.replyTo + 1 }).entries.find((candidate) => candidate.seq === entry.replyTo);
              if (found && (found.text.trim() || found.actions?.length)) {
                refEntry = found;
                reminderIncluded.add(found.seq);
              }
            }
            reminderIncluded.add(entry.seq);
            historyEntries.push({ entry, refEntry });
          }
        } catch { /* 읽은 이력이 없어도 새 말은 싣는다. */ }
        const omittedLine = omittedCount > 0
          ? `${omittedCount} other unread post${omittedCount === 1 ? "" : "s"}, not addressed to you. If needed, use conversation search with target:"taskforce" and this TaskForce's id.`
          : null;
        if (!historyEntries.length && !entries.length && !omittedLine) {
          tfContextSeqs.set(id, []);
          return [];
        }
        let liveState: TaskforceState | null = null;
        if (deps.taskforce) {
          try { liveState = deps.taskforce.read(id); } catch { liveState = null; }
          if (!liveState || !liveState.members.includes(commodoreId)) {
            tfContextSeqs.set(id, []);
            return [];
          }
        }
        const room = taskforceRefs
          ? taskforceRefs.bindRoom(liveState ?? { id: tf.id, name: tf.name, members: tf.members })
          : undefined;
        const note = paused ? "chain paused; reminder only, do not speak" : undefined;
        const head = room
          ? formatTaskforceHeadLine(room, liveState?.topic ?? tf.topic, note)
          : [`TaskForce ${JSON.stringify(tf.name)} (id: ${tf.id}) — topic: ${tf.topic}${note ? ` (${note})` : ""}`, `Members: ${tf.members.map((memberId) => `${tfAliasOf(memberId)} (${memberId})`).join(", ")}`].join("\n");
        const history: string[] = [];
        const historySeqs: number[] = [];
        for (const unit of [...historyEntries].reverse()) {
          const entryLine = formatTaskforceEntryLine(unit.entry, tfAliasOf, room);
          const unitText = unit.refEntry
            ? `${entryLine}\n  ↳ Reply context only: ${formatTaskforceEntryLine(unit.refEntry, tfAliasOf, room)}`
            : entryLine;
          const remaining = 8000 - historyChars;
          const marker = " …[history truncated]";
          if (remaining <= marker.length + 1) break;
          const clipped = unitText.length + 1 > remaining;
          const shown = clipped ? unitText.slice(0, remaining - marker.length - 1) + marker : unitText;
          history.unshift(shown);
          historySeqs.unshift(unit.entry.seq);
          historyChars += shown.length + 1;
          if (clipped) break;
        }
        tfContextSeqs.set(id, historySeqs);
        const lines: string[] = [];
        for (const item of entries) {
          lines.push(`${formatTaskforceEntryLine(item.entry, tfAliasOf, room)}${item.imageNote}`);
          if (item.refEntry) lines.push(`  ↳ Reply context only: ${formatTaskforceEntryLine(item.refEntry, tfAliasOf, room)}${item.refImageNote}`);
        }
        return history.length || lines.length || omittedLine ? [[
          head,
          ...(history.length ? ["Recent conversation reminder (already read; not new utterances):", ...history] : []),
          ...(lines.length ? ["New utterances for you:", ...lines] : []),
          ...(omittedLine ? [omittedLine] : []),
        ].join("\n")] : [];
      });
    };
    return { formatPrompt, tfImages, tfWatermark, tfTakeSeqs, tfJudgedSeqs, tfContextSeqs, tfImageBytes, tfImageBase64Bytes };
  };

  // 제독 질문은 일반 깨움의 묶음이나 1:1 원장에 넣지 않는다. 같은 실행기의 빈 차례에만
  // 한 건씩 맡기고, 질문 중 들어온 사람·보드·TF 깨움은 원래의 지연 정책으로 돌려보낸다.
  const runQueries = (runner: Runner) => {
    const { resident, queries, commodoreId } = runner;
    // 사람의 1:1 말이 기다리면 갑판의 말은 그 턴 뒤로 물러난다.
    const yields = () => runner.messages.length > 0 && queries[0]?.query.deck === true;
    if (resident.inflight || !queries.length || runner.stopping || disposed || yields()) return;
    if (runner.phase !== "idle" || !canRun(commodoreId)) {
      for (const request of queries.splice(0)) request.finish("commodore_unavailable");
      return;
    }
    runner.queryWakePending = false;
    void resident.drain(async () => {
      const request = queries.shift();
      if (!request) return;
      const { query } = request;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let code = "commodore_query_failed";
      try {
        if (runner.stopping || disposed) return;
        const expiresAt = request.start();
        if (expiresAt === null) return;
        runner.queryActive = true;
        const asked = runner.activeQuery = { id: query.queryId, cancelled: false };
        runner.currentTurn = { turnId: `q_${query.queryId}`, source: "wake" };
        setPhase(runner, "turn");
        const session = resident.session;
        const { event } = resident.rotation(!!session && (!session.isAlive() || coordinatesChanged(runner)),
          0, 0, !!session?.hasBackgroundTasks() || hasOpenAsks(commodoreId));
        if (event) {
          if (session) await resident.close();
          if (runner.stopping || runner.turnStopRequested || disposed) return;
          await openSession(runner, event, true);
        }
        const active = resident.session;
        if (!active || asked.cancelled || runner.stopping || runner.turnStopRequested || disposed || !canRun(commodoreId) || coordinatesChanged(runner) || expiresAt <= now()) return;
        timer = setTimeout(() => active.cancel(), expiresAt - now());
        timer.unref?.();
        await active.query(admiralQueryPrompt(query), request.onTool, { readOnly: query.deck === true });
        resident.finished();
        code = "commodore_no_reply";
      } catch (error) {
        deps.recordFailure?.("commodore_query_failed", error);
      } finally {
        if (timer) clearTimeout(timer);
        runner.queryActive = false;
        runner.activeQuery = null;
        runner.turnStopRequested = false;
        runner.postStopMessageArrived = false;
        if (!runner.stopping && !disposed && runner.phase === "turn") setPhase(runner, "idle");
        request.finish(code);
      }
    }, () => {
      if (runner.stopping || disposed) return;
      if (runner.queryWakePending && pendingSize(runner) && !runner.coalesce) scheduleTurn(runner);
      else scheduleIdleReclaim(runner);
    }, () => !!queries.length && !runner.stopping && !disposed && !yields());
  };

  const afterRuntimeTurn = (runner: Runner) => {
    const stoppedTurn = runner.turnStopRequested;
    const postStopMessage = runner.postStopMessageArrived;
    runner.turnStopRequested = false;
    runner.postStopMessageArrived = false;
    if (runner.turnDelegation?.recalled) dropLifecycleOnly(runner);
    runner.turnDelegation = null;
    if (runner.runtimeTurnDone) {
      const nextDone = runner.runtimeTurnDone;
      void runner.resident.drain(async () => { await nextDone; }, () => afterRuntimeTurn(runner));
      return;
    }
    if (runner.queries.length) queueMicrotask(() => runQueries(runner));
    if ((stoppedTurn && !postStopMessage) || !pendingSize(runner) || runner.stopping || disposed || runner.phase === "retrying" || runner.phase === "error") {
      runner.immediateNext = false;
      scheduleIdleReclaim(runner);
      return;
    }
    if (runner.immediateNext) { runner.immediateNext = false; schedule(runner, 0, () => { void runTurn(runner); }); return; }
    scheduleTurn(runner);
  };

  const runTurn = async (runner: Runner): Promise<void> => {
    if (runner.stopping || disposed) return;
    if (!canRun(runner.commodoreId)) return;
    if (runner.resident.inflight) { runner.queryWakePending = true; return runner.resident.inflight; }
    // 보고를 묶는 동안 새 턴이나 백그라운드 작업이 시작되면 그 목표의 유휴 사유만 거둔다.
    for (const [id, queue] of runner.boardWakes) {
      if (queue.has("settled") && runner.board?.stillIdle?.(id) === false) {
        queue.delete("settled");
        if (!queue.size) runner.boardWakes.delete(id);
      }
    }
    if (!pendingSize(runner)) {
      // 재시도를 기다리던 위임이나 유휴 사유를 거둬 할 일이 없어졌다.
      if (runner.phase === "retrying") { setPhase(runner, "idle"); scheduleRoutines(runner); }
      scheduleIdleReclaim(runner);
      return;
    }
    tfWaits.delete(runner.commodoreId);
    // 읽지 않은 판단 항목 없는 taskforce 깨움은 턴을 세우지 않는다 — 이유를 걷고 판단 중에서도
    // 뺀다(빈 깨움 턴의 1:1 기록·유료 호출을 아낀다). 남은 이유가 없으면 쉰다.
    if (runner.pending.has("taskforce") && deps.taskforce && !tfWakeable(runner.commodoreId)) {
      runner.pending.delete("taskforce");
      let memberIds: readonly string[] = [];
      try { memberIds = deps.taskforce.list().filter((tf) => tf.members.includes(runner.commodoreId)).map((tf) => tf.id); } catch { /* 읽을 수 없으면 다음 기회에 */ }
      const candidates = new Set([...memberIds, ...[...tfJudging.entries()].flatMap(([tfId, set]) => set.has(runner.commodoreId) ? [tfId] : [])]);
      for (const tfId of candidates) {
        if (!isTfMember(tfId, runner.commodoreId)) { judgingDropQuiet(tfId, runner.commodoreId); continue; }
        let left = 0;
        try { left = deps.taskforce.pending(tfId, runner.commodoreId).filter((entry) => tfNeedsJudgment(entry, runner.commodoreId)).length; } catch { continue; }
        if (!left) judgingDropQuiet(tfId, runner.commodoreId);
      }
      if (!pendingSize(runner)) { setPhase(runner, "idle"); scheduleRoutines(runner); scheduleIdleReclaim(runner); return; }
    }
    clearCoalesce(runner); runner.resident.cancelRetry(); runner.resident.cancelIdle();
    let turnSucceeded = false;
    let turnQuiet = false;
    let activeSession: CommodoreSession | null = null;
    return runner.resident.drain(async () => {
      if (runner.stopping || disposed) return;
      // 이미 수락한 말은 순서를 지키며 나눈다. 초과분은 다음 턴에 남고 빠지지 않는다.
      if (runner.admiralAnswers.size) deps.store.refreshAskRoutes(runner.commodoreId);
      const answer = runner.admiralAnswers.entries().next().value;
      // 위임받은 일을 하다 동료에게 물어본 답이면 그 위임을 잇는다. 어느 위임인지 기록으로 하나가 정해질 때만이다.
      const continued = (entry: ReceivedMessage | undefined) => entry ? deps.store.repliedDelegation(runner.commodoreId, entry) : null;
      const replied = answer || runner.messages.length ? null : continued(runner.mail[0]);
      let boardOwner: string | undefined;
      if (!answer && !runner.messages.length && !runner.mail.length) {
        for (const id of runner.boardWakes.keys()) {
          boardOwner = ownerOf(runner, id);
          if (boardOwner) break;
        }
      }
      const admiralDelegationId = answer?.[1] ?? runner.messages[0]?.admiralDelegationId ?? replied?.id ?? boardOwner;
      const delegation: Runner["turnDelegation"] = admiralDelegationId ? { id: admiralDelegationId, recalled: false } : null;
      runner.turnDelegation = delegation;
      const isRecalled = () => delegation?.recalled === true;
      /** 세션을 여는 동안 이 차례의 위임을 거뒀다. 건네지 않고 남은 일을 다시 고른다. */
      const passOver = () => {
        runner.immediateNext = true;
        setPhase(runner, "idle");
      };
      let batchBytes = 0;
      let batchBase64Bytes = 0;
      let batchChars = 0;
      let batchCount = 0;
      for (const message of runner.messages) {
        if (answer || (batchCount && (admiralDelegationId || message.admiralDelegationId))) break;
        // 실패 재시도 턴에는 원래 실패한 메시지만 싣고, 뒤에 들어온 새 메시지는 다음 턴에 최신 계정 선택으로 보낸다.
        if (batchBytes + (message.imageBytes ?? 0) > MAX_COMMODORE_TURN_IMAGE_BYTES || batchChars + message.text.length > MAX_COMMODORE_TURN_MESSAGE_CHARS) break;
        batchBytes += message.imageBytes ?? 0; batchChars += message.text.length; batchCount += 1;
      }
      // 배치의 글자 상한은 문맥 크기 방어다. 남은 말은 다음 턴에 싣는다.
      // 사람·mail·TF가 턴 상한을 나눈다 — 각자 따로 고르면 합쳐서 초과한다.
      let mailChars = 0;
      let mailBytes = 0;
      let mailCount = 0;
      for (const entry of runner.mail) {
        // 위임을 잇는 답은 그 위임의 답끼리만 싣고, 다른 턴에는 섞지 않는다.
        if ((admiralDelegationId && !replied) || continued(entry)?.id !== replied?.id) break;
        // 실패 재시도 턴에는 원래 실패한 사령관 연락만 싣고, 새로 도착한 연락은 다음 턴에 최신 계정 선택으로 보낸다.
        const bytes = entry.imageBytes ?? 0;
        if (batchChars + mailChars + entry.text.length > MAX_COMMODORE_TURN_MESSAGE_CHARS || batchBytes + mailBytes + bytes > MAX_COMMODORE_TURN_IMAGE_BYTES) break;
        mailChars += entry.text.length;
        mailBytes += bytes;
        mailCount += 1;
      }
      let taskforceInput: ReturnType<typeof prepareTaskforceTurn> | undefined;
      const selected = runner.messages.slice(0, batchCount);
      const mailSelected = runner.mail.slice(0, mailCount);
      let preparedMessages: (string | { text: string; images: Extract<AgentInputBlock, { type: "image" }>[] })[] = [];
      let preparedMail: readonly Extract<CommodoreTranscriptEntry, { kind: "received" }>[] = [];
      let mailImages: readonly { readonly messageId: string; readonly images: readonly Extract<AgentInputBlock, { type: "image" }>[] }[] = [];
      let mailBase64Bytes = 0;
      let session = runner.resident.session;
      /** 이 턴이 실패 뒤 폴백으로 열렸는가 — 같은 배치의 재실패를 격리 판정에 쓴다. */
      let failureFallback = false;
      /** 첨부 준비 중 예외를 낸 바로 그 메시지 — 선두가 아닌 뒤쪽 메시지가 잃은 첨부일 때 앞의 정상 메시지를 버리지 않는다. */
      let failingMessage: QueuedMessage | undefined;
      try {
        // 교대 — 좌표·언어가 바뀌었거나 이미지 예산을 넘었거나 마지막 턴 뒤 1시간이 지났거나 재시작 뒤다. 새 세션은 최근 행위 요약으로 연다.
        // 문맥 길이는 교대 사유가 아니다 — 세션이 스스로 압축해 이어 간다. 유휴 교대는 따로 알리지 않고 원래 깨운 그 턴에 새 세션을 쓴다.
        preparedMessages = selected.map((message) => {
          failingMessage = message;
          if (!message.attachments?.length) return message.text;
          const images = readMessageImages(runner.commodoreId, message);
          return { text: `${message.text}\n\nAttached images from the person (copy with attachmentIds; do not reconstruct them as text):\n${images.map((image, index) => `${index + 1}. ${image.id}`).join("\n")}`, images: images.map((image) => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.mime, data: Buffer.from(image.bytes).toString("base64") } })) };
        });
        failingMessage = undefined;
        batchBase64Bytes = preparedMessages.reduce((total, message) => total + (typeof message === "string" ? 0 : message.images.reduce((bytes, image) => bytes + image.source.data.length, 0)), 0);
        // 사령관 연락의 이미지 — 사람 메시지와 같은 턴·세션 예산에 센다. 사본은 수신 때 저장소에서 받았다.
        // 원본을 잃은 mail 한 건이 큐 전체를 막지 않게 텍스트만 전달하고 받은 처리를 확정한다(복사는 attachment_not_available).
        const loadedMail = mailSelected.map((entry) => {
          if (!entry.attachments?.length) return { entry, images: [] as Extract<AgentInputBlock, { type: "image" }>[] };
          if (!entry.messageId) return { entry: { ...entry, attachments: undefined, imageBytes: undefined, text: `${entry.text}\n(images omitted: original expired before delivery)` }, images: [] as Extract<AgentInputBlock, { type: "image" }>[] };
          try {
            const stored = entry.attachments.map((attachment) => {
              const image = deps.store.images.read(runner.commodoreId, entry.messageId!, attachment.id);
              if (!image || image.id !== attachment.id) throw new Error("attachment_not_found");
              return image;
            });
            if (stored.length !== entry.attachments.length) throw new Error("attachment_not_found");
            const blocks = stored.map((image) => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.mime, data: Buffer.from(image.bytes).toString("base64") } }));
            return { entry, images: blocks };
          } catch {
            return { entry: { ...entry, attachments: undefined, imageBytes: undefined, text: `${entry.text}\n(images omitted: original expired before delivery)` }, images: [] as Extract<AgentInputBlock, { type: "image" }>[] };
          }
        });
        preparedMail = loadedMail.map(({ entry }) => entry);
        mailImages = loadedMail.filter(({ images }) => images.length).map(({ entry, images }) => ({ messageId: entry.messageId!, images }));
        mailBase64Bytes = loadedMail.reduce((total, { images }) => total + images.reduce((bytes, image) => bytes + image.source.data.length, 0), 0);
        batchBytes += mailBytes;
        batchBase64Bytes += mailBase64Bytes;
        taskforceInput = prepareTaskforceTurn(runner.commodoreId, batchChars + mailChars, batchBytes, !!admiralDelegationId);
        batchBytes += taskforceInput.tfImageBytes;
        batchBase64Bytes += taskforceInput.tfImageBase64Bytes;
        if (session && !session.isAlive()) {
          if (runner.resident.session === session) await runner.resident.close();
          runner.resident.rotateNext ??= "replaced";
          session = null;
        }
        failureFallback = runner.resident.rotateNext === "replaced" && runner.failedBatch !== null;
        const { event, silentIdle } = runner.resident.rotation(!!session && coordinatesChanged(runner),
          batchBytes, batchBase64Bytes, !!session?.hasBackgroundTasks() || hasOpenAsks(runner.commodoreId));
        if (event || !session) {
          if (session) await runner.resident.close();
          session = await openSession(runner, event ?? "opened");
          // 인증 확인·기동을 기다리는 동안 계정이 바뀌면 큐를 소비하지 않고 새 좌표로 다시 연다.
          if (!runner.stopping && coordinatesChanged(runner)) {
            runner.resident.rotateNext = "replaced";
            runner.immediateNext = true;
            setPhase(runner, "idle");
            return;
          }
          if (event === "replaced" && !silentIdle && !isRecalled()) wake(runner, "rotated");
        }
        activeSession = session;
      } catch (error) {
        if (runner.stopping) return;
        if (isRecalled()) { passOver(); return; }
        for (const [tfId, seqs] of taskforceInput?.tfJudgedSeqs ?? []) {
          if (seqs.length) recordTfOutcome(tfId, runner.commodoreId, "failed", seqs.at(-1));
        }
        const code = failureCode(error, "session_failed");
        // 첨부를 잃은 말은 다시 보내도 성공할 수 없다 — 같은 배치를 재시도하지 않고 실제로 실패한 그 메시지만 건너뛴다.
        const target = failingMessage ?? selected[0];
        if (code === "attachment_not_found" && target) { isolateMessage(runner, target, code, classifyFailure(error).detail); return; }
        if (CLI_CAUSE_FAILURES.has(code)) { settleCliFailure(runner, code, classifyFailure(error).detail, selected.map((message) => message.seq)); return; }
        scheduleRetry(runner, code);
        return;
      }
      // 여는 동안 꺼졌다 — 막 연 세션은 stop() 이 거둔다. 턴도 상태 방송도 하지 않는다.
      if (runner.stopping) return;
      if (isRecalled()) { passOver(); return; }
      const { tfImages, tfWatermark, tfTakeSeqs, tfJudgedSeqs, tfContextSeqs } = taskforceInput;
      const tfPrompt = taskforceInput.formatPrompt(runner.sessionFirstTurn, session.taskforceRefs);
      // 이유는 세션이 열린 뒤에 거둔다 — 열지 못하면 그대로 남아 재시도 턴에 실린다. 보드 대기 상태의 수는 지금 보드에서 다시 센다
      // (모인 동안 사령관 자신이 완료한 목표는 빠진다); 그새 사라진 대기 상태는 이유에서 내린다.
      const boardWatch = admiralDelegationId && !boardOwner ? undefined : runner.board;
      const digest = boardWatch?.recount(boardOwner) ?? new Map();
      const routines = deps.store.read(runner.commodoreId)?.routines ?? [];
      const due = admiralDelegationId ? [] : runner.routineScheduler.due(routines, now);
      if (due.length && !runner.pending.has("routine")) runner.pending.set("routine", { details: [] });
      // 위임·답변 각각을 단독 턴으로 처리한다. 보드·메일·직접 대화는 다음 턴까지 보류한다.
      const selectedReasons = admiralDelegationId
        ? [...runner.pending.entries()].filter(([code]) => SESSION_LIFECYCLE_CODES.has(code) || (!answer && !boardOwner && code === (replied ? "mail" : "message")))
        : [...runner.pending.entries()].filter(([code, reason]) => (code !== "answered" || !runner.admiralAnswers.size || reason.count)
          && (code !== "mail" || mailCount > 0 || !continued(runner.mail[0])));
      for (const [code] of selectedReasons) runner.pending.delete(code);
      const selectedBoard = new Map<string, Map<WakeCode, PendingReason>>();
      const batch = new Map(selectedReasons);
      if (boardOwner || !admiralDelegationId) {
        for (const [id, queue] of runner.boardWakes) {
          if (ownerOf(runner, id) !== boardOwner) continue;
          selectedBoard.set(id, queue);
          runner.boardWakes.delete(id);
          mergeReasons(batch, queue);
        }
      }
      const restoreBoard = () => {
        for (const [id, queue] of selectedBoard) mergeReasons(boardQueue(runner, id), queue);
      };
      const pending = [...batch].flatMap(([code, reason]): [WakeCode, PendingReason][] => {
        if (code === "routine") {
          // 소비한 일회성은 재시도하되, 사람이 그새 끄거나 지운 반복 루틴은 실행하지 않는다.
          const attempts = new Map((reason.routines ?? []).flatMap((attempt) => {
            const current = routines.find((r) => r.id === attempt.id);
            return current?.enabled ? [[attempt.id, { ...attempt, name: current.name, task: current.task }] as const]
              : !current && attempt.once ? [[attempt.id, attempt] as const] : [];
          }));
          for (const routine of due) attempts.set(routine.id, { id: routine.id, name: routine.name, task: routine.task, once: routine.schedule.kind === "once" });
          const selected = [...attempts.values()];
          return selected.length ? [[code, { details: selected.map((r) => `${r.name}: ${r.task}`), routines: selected }]] : [];
        }
        if (!BOARD_CODES.has(code)) return [[code, reason]];
        const count = digest.get(code as CommodoreBoardWakeCode) ?? 0;
        return count ? [[code, { ...reason, count }]] : [];
      });
      if (answer) pending.push(["answered", { count: 1, details: ["read only ask " + answer[0] + " with ask list"] }]);
      if (runner.admiralAnswers.size && !runner.pending.has("answered")) runner.pending.set("answered", { details: [] });
      if (!pending.length) {
        if (pendingSize(runner) > 0) runner.immediateNext = true;
        setPhase(runner, "idle");
        scheduleRoutines(runner);
        return;
      }
      if (due.length) {
        const restore = runner.routineScheduler.consume(due);
        try { deps.store.routinesRun(runner.commodoreId, due.map((r) => r.id)); }
        catch (error) {
          restore();
          restoreBoard();
          for (const [code, reason] of selectedReasons) runner.pending.set(code, reason);
          scheduleRetry(runner, failureCode(error, "routine_save_failed"));
          return;
        }
      }
      const messages = runner.messages.splice(0, batchCount);
      const reasons = pending.map(([code, reason]) => wakeToken(code, reason.count));
      const notices = admiralDelegationId ? [] : (deps.store.read(runner.commodoreId)?.routineNotices ?? []).slice(0, 20);
      const recalledTold = runner.recalledIn?.session === session ? runner.recalledIn : null;
      // 위임 턴의 요청은 사람의 말이 아니다 — 세션이 위임 표식으로 대신 싣는다.
      const sentences = [...pending.flatMap(([code, reason]) => (admiralDelegationId && code === "message" ? [] : [wakeSentence(code, reason)])), ...notices.map((n) => `The person removed routine "${n.name}". Do not recreate it without their request.`),
        ...(recalledTold?.requests.map(recalledSentence) ?? []),
        ...(replied ? [`This continues an unfinished Admiral request with a Commodore's answer to what you asked for it. Finish that request and admiral_report. The request: ${JSON.stringify(replied.request)}`] : [])];
      const scope = boardWatch?.scope(new Map(pending.map(([code, reason]) => [code, [...(reason.ids?.keys() ?? [])]])), boardOwner);
      // 깨운 목표(대기 중·정체·맡김)의 보드 요약과 깨우지 않고 모은 단계 이동 — 모델이 이 턴에 읽는다.
      const brief = boardWatch?.brief([...new Set(pending.flatMap(([, reason]) => [...(reason.ids?.keys() ?? [])]))],
        scope, boardOwner, batch.get("consultation")?.ids, batch.get("returned")?.ids);
      const board = brief?.text;
      const turnId = `t_${randomUUID()}`;
      const hasHumanMessages = messages.length > 0;
      const hasOtherWake = pending.some(([code]) => code !== "message" && !SESSION_LIFECYCLE_CODES.has(code));
      const hasNonObjectiveWake = pending.some(([code]) => NON_OBJECTIVE_WAKE_CODES.has(code));
      const wokeIds = scope?.woke.map((item) => item.id) ?? [];
      const wokeMore = (scope?.woke.length ?? 0) > MAX_SCOPE_ITEMS;
      const messageThreadIds = messages.map((message) => message.threadObjectiveId);
      const uniqueMessageThreadIds = [...new Set(messageThreadIds.filter((id): id is string => id !== undefined))];
      let turnSource: CommodoreTurnSource;
      let turnThreadObjectiveId: string | undefined;
      if (!hasHumanMessages) {
        turnSource = "wake";
        if (!hasNonObjectiveWake && scope && scope.woke.length === 1 && !wokeMore) {
          turnThreadObjectiveId = scope.woke[0]!.id;
        }
      } else if (!hasOtherWake) {
        turnSource = "human";
        if (messageThreadIds.every((id) => id !== undefined) && uniqueMessageThreadIds.length === 1) {
          turnThreadObjectiveId = uniqueMessageThreadIds[0];
        }
      } else {
        turnSource = "mixed";
      }
      const turnObjectiveIds = [...new Set([...wokeIds, ...uniqueMessageThreadIds])].slice(0, MAX_SCOPE_ITEMS);
      runner.currentTurn = {
        turnId,
        source: turnSource,
        ...(turnThreadObjectiveId ? { threadObjectiveId: turnThreadObjectiveId } : {}),
        ...(turnObjectiveIds.length ? { objectiveIds: turnObjectiveIds } : {}),
      };
      setPhase(runner, "turn");
      // 이미지는 턴이 성공한 뒤에만 세션 예산에 센다 — 실패한 턴이 재시도의 예산을 미리 먹으면
      // 같은 메시지가 새 세션 없이 한도를 넘긴 것으로 보인다(누적은 성공 결말에서).
      const mail = runner.mail.splice(0, mailCount);
      runner.turnMessages = messages;
      runner.turnMail = preparedMail;
      runner.turnSent.clear();
      runner.tfPosts = [];
      // TF 판단 턴 — TF 항목을 싣고 사람의 1:1 메시지·mail·사람에게 말 거는 다른 이유가 없으면 조용하다.
      // 세션 수명주기(교대·재시작·재시도)는 깨움 문장만 보탤 뿐 조용함을 깨지 않는다.
      // 판단 항목이 비어 블록이 비었어도 taskforce로 깬 턴은 조용히 넘긴다(빈 깨움 방어).
      const quiet = !mail.length && !messages.length && pending.length > 0
        && pending.some(([code]) => code === "taskforce")
        && pending.every(([code]) => QUIET_OK_REASONS.has(code));
      turnQuiet = quiet;
      // 이 턴 구간의 시작 — 성공한 턴의 보드 쓰기 묶음을 여기서부터 모은다.
      const turnStartSeq = (() => {
        try { return deps.store.transcriptRead(runner.commodoreId, { limit: 1 }).entries.at(-1)?.seq ?? 0; }
        catch { return 0; }
      })();
      const prevSessionFirstTurn = runner.sessionFirstTurn;
      const prevOpenUIFeedback = runner.openUIFeedback;
      const prevReplacementSummary = runner.replacementSummary;
      const prevErrandsUnseen = runner.errandsUnseen;
      let outcome: CommodoreTurnOutcome | undefined;
      let stoppedByPerson = false;
      let deferredByRuntime = false;
      try {
        const openUIFeedback = admiralDelegationId ? undefined : runner.openUIFeedback;
        if (!admiralDelegationId) runner.openUIFeedback = undefined;
        runner.sessionFirstTurn = false;
        holdErrands(runner.commodoreId, false);
        runner.tfJudgedSeqs = tfJudgedSeqs;
        for (const [tfId, seqs] of tfJudgedSeqs) {
          if (seqs.length) judgingAdd(tfId, runner.commodoreId, seqs.at(-1)!, true);
        }
        const judgedTfIds = [...tfJudgedSeqs.entries()].filter(([, seqs]) => seqs.length > 0).map(([tfId]) => tfId);
        let turnTaskforceId = judgedTfIds.length === 1 ? judgedTfIds[0] : undefined;
        if (!turnTaskforceId && !admiralDelegationId && pending.some(([code]) => code === "answered")) {
          const unreadTfIds = [...new Set((deps.store.read(runner.commodoreId)?.asks ?? [])
            .filter((ask) => ask.settled?.outcome === "answered" && ask.readAt === undefined && ask.taskforceId)
            .map((ask) => ask.taskforceId!))];
          if (unreadTfIds.length === 1) turnTaskforceId = unreadTfIds[0];
        }
        outcome = await session.turn({ turnId, ...(admiralDelegationId ? { admiralDelegationId } : {}), ...(turnTaskforceId ? { taskforceId: turnTaskforceId } : {}), source: turnSource, hasNonObjectiveWake, ...(turnThreadObjectiveId ? { threadObjectiveId: turnThreadObjectiveId } : {}), reasons, sentences, ...(openUIFeedback ? { openUIFeedback } : {}), ...(scope ? { scope } : {}), ...(board ? { board } : {}), ...(admiralDelegationId && !replied ? {} : firstTurnSummary(runner)), ...(messages.length ? { messages: preparedMessages } : {}), ...(mail.length ? { mail: preparedMail } : {}), ...(mailImages.length ? { mailImages } : {}), ...(tfPrompt.length ? { taskforce: tfPrompt } : {}), ...(tfImages.length ? { taskforceImages: tfImages } : {}), ...(quiet ? { quietText: true as const } : {}) });
        deferredByRuntime = outcome.outcome === "error" && outcome.error === "runtime_turn_active";
        if (!deferredByRuntime) {
          stoppedByPerson = runner.turnStopRequested && outcome.outcome !== "ok";
          if (answer && (outcome.outcome === "ok" || stoppedByPerson)) {
            deps.store.askRead(runner.commodoreId, [answer[0]]);
            runner.admiralAnswers.delete(answer[0]);
            if (!runner.admiralAnswers.size && !runner.pending.get("answered")?.count) runner.pending.delete("answered");
          }
          // 성공하거나 사람이 멈춘 턴에 건넨 말은 소비됐다. 재실리지 않으므로 아직 전하지 않은 멘션도 여기서 확정한다.
          if (outcome.outcome === "ok" || stoppedByPerson) for (const message of runner.turnMessages) if (message.mentions?.length) record(runner, { kind: "mention-result", messageSeq: message.seq, unrelayed: message.mentions.filter((peer) => !runner.turnSent.has(peer.id)) });
        }
      } finally {
        delete runner.tfJudgedSeqs; runner.turnMessages = []; runner.turnMail = [];
        if (outcome?.outcome !== "ok") brief?.rollback?.();
      }
      if (deferredByRuntime) {
        runner.mail.unshift(...mail);
        runner.messages.unshift(...messages);
        restoreBoard();
        for (const [code, original] of selectedReasons) {
          const reason = code === "routine" ? pending.find(([key]) => key === code)?.[1] : original;
          if (!reason) continue;
          const existing = runner.pending.get(code);
          if (!existing) runner.pending.set(code, reason);
          else if (code === "routine") {
            existing.routines = [...new Map([...(reason.routines ?? []), ...(existing.routines ?? [])].map((attempt) => [attempt.id, attempt])).values()];
          }
        }
        const dueRoutine = due.length > 0 ? pending.find(([key]) => key === "routine")?.[1] : undefined;
        if (dueRoutine) {
          const existing = runner.pending.get("routine");
          if (!existing) runner.pending.set("routine", dueRoutine);
          else existing.routines = [...new Map([...(dueRoutine.routines ?? []), ...(existing.routines ?? [])].map((attempt) => [attempt.id, attempt])).values()];
        }
        runner.sessionFirstTurn = prevSessionFirstTurn;
        runner.openUIFeedback = prevOpenUIFeedback;
        runner.replacementSummary = prevReplacementSummary;
        runner.errandsUnseen = prevErrandsUnseen;
        runner.immediateNext = true;
        return;
      }
      if (outcome.outcome === "ok") {
        brief?.acknowledge();
        // 성공한 턴만 세션의 이미지 예산에 센다 — 실패한 턴이 재시도 예산을 미리 먹지 않는다.
        // 성공은 같은-세션 일시 오류 연속 실패도 끝낸다.
        runner.resident.recordImages(batchBytes, batchBase64Bytes);
        runner.failedBatch = null;
        // 이 턴 중에 더 거뒀으면 새 말이 섰으니 남긴다.
        if (runner.recalledIn === recalledTold) runner.recalledIn = null;
        for (let at = 0; at < mail.length; at += MAX_TRANSCRIPT_PAGE) record(runner, { kind: "received-read", seqs: mail.slice(at, at + MAX_TRANSCRIPT_PAGE).map((entry) => entry.seq) });
        // 받은 처리 확정 뒤 명시적 회수 — 보호가 풀린 사본의 초과분을 다음 저장까지 남기지 않는다.
        if (mail.length) { try { deps.store.images.trim(runner.commodoreId); } catch { /* 다음 정리에 다시 거둔다. */ } }
      } else if (replied && isRecalled()) {
        // 거둔 위임의 답은 소비한다. 되돌리면 보통 연락으로 다시 돌며 거둔 일을 이어 한다.
        for (let at = 0; at < mail.length; at += MAX_TRANSCRIPT_PAGE) record(runner, { kind: "received-read", seqs: mail.slice(at, at + MAX_TRANSCRIPT_PAGE).map((entry) => entry.seq) });
      } else runner.mail.unshift(...mail);
      // 사람이 멈춘 턴의 초기 입력도 소비한다. 첨부 원본 보관만 풀고 기록 사본·세션 이미지 예산은 유지한다.
      if (outcome.outcome === "ok" || stoppedByPerson) {
        releaseMessages(runner, messages);
        // 이 말이 CLI 원인으로 「미배달」이 된 적이 있으면 이제 소비됐다 — 닫지 않으면 다음 기동이 같은 말을 다시 싣는다.
        const consumed = messages.map((message) => message.seq).filter((seq) => runner.cliUndelivered.delete(seq));
        for (let at = 0; at < consumed.length; at += MAX_TRANSCRIPT_PAGE) record(runner, { kind: "delivered", seqs: consumed.slice(at, at + MAX_TRANSCRIPT_PAGE) });
      }
      if (stoppedByPerson && !runner.messages.length) runner.pending.delete("message");
      if (outcome.outcome === "ok") {
        // 알림 확인 저장 실패는 성공한 작업을 재실행하지 않는다. 남은 알림은 다음 턴에 다시 실린다.
        try { deps.store.routineNoticesRead(runner.commodoreId, notices.map((n) => n.id)); }
        catch { record(runner, { kind: "error", code: "routine_save_failed" }); }
        // TF — 읽은 위치를 전진시킨다(실패하면 그대로 두어 다음 턴이 다시 싣는다).
        // 말 없이 끝낸 성원은 silent로, 말한 성원은 말할 때 이미 spoke로 남았다.
        if (deps.taskforce) {
          const posted = new Set(runner.tfPosts.map((post) => post.taskforceId));
          for (const [tfId, watermark] of tfWatermark) {
            const included = [...(tfTakeSeqs.get(tfId) ?? []), ...(tfContextSeqs.get(tfId) ?? [])].sort((a, b) => a - b);
            let through = watermark;
            for (const seq of included) { if (seq === through + 1) through = seq; else if (seq > through + 1) break; }
            if (through > watermark && isTfMember(tfId, runner.commodoreId)) {
              try { deps.taskforce.advanceReadSeq(tfId, runner.commodoreId, through); }
              catch (error) { console.warn(`[objectives] taskforce read advance failed: ${error instanceof Error ? error.message : String(error)}`); }
            }
            const judged = tfJudgedSeqs.get(tfId)?.at(-1);
            if (!posted.has(tfId) && judged !== undefined) recordTfOutcome(tfId, runner.commodoreId, "silent", judged);
          }
          // 같은 턴에 말하고 보드도 쓴 성원의 묶음 — 그 말 아래에 덧붙인다.
          const writes = collectTurnBoardWrites(runner.commodoreId, turnStartSeq);
          if (writes.length && runner.tfPosts.length) {
            for (let at = 0; at < writes.length; at += 8) {
              const actions = writes.slice(at, at + 8);
              for (const post of runner.tfPosts) {
                try { deps.taskforce.appendActions(post.taskforceId, runner.commodoreId, { actions, replyTo: post.seq, ...(post.after ? { after: post.after } : {}) }); }
                catch (error) { console.warn(`[objectives] taskforce actions append failed: ${error instanceof Error ? error.message : String(error)}`); }
              }
            }
          }
        }
      }
      noteOutcome(runner, outcome);
      if (!session.isAlive()) {
        if (runner.resident.session === session) await runner.resident.close();
        runner.resident.rotateNext ??= "replaced";
      }
      refreshContextDetail(runner);
      // 턴은 끝났지만 정산 전에 거둔 위임 — 줄로 돌려놓지 않고 닫는다.
      const recalled = outcome.outcome !== "ok" && !stoppedByPerson && isRecalled();
      if (recalled && messages.length) {
        releaseMessages(runner, messages);
        for (const { seq } of messages) runner.cliUndelivered.delete(seq);
        record(runner, { kind: "skipped", ...skippedOf(messages[0]), seqs: messages.map((message) => message.seq), code: RECALLED });
      }
      /** 실패·취소된 TF 턴의 항목은 다시 줄을 선다 — 말한 성원은 말할 때 이미 spoke로 남았다. */
      const markTurnTfFailed = () => {
        if (!deps.taskforce) return;
        const posted = new Set(runner.tfPosts.map((post) => post.taskforceId));
        for (const [tfId, seqs] of tfJudgedSeqs) {
          if (!posted.has(tfId) && seqs.length) recordTfOutcome(tfId, runner.commodoreId, "failed", seqs.at(-1));
        }
      };
      if (runner.stopping) {
        // 종료로 끊긴 말은 stop()이 미배달로 남긴다. 단, 사람이 명시적으로 멈춘 턴에 건넨 말은 종료가 겹쳐도 다시 싣지 않는다.
        if (outcome.outcome !== "ok") {
          if (!stoppedByPerson && !recalled) runner.messages.unshift(...messages);
          keepUnheard(runner, pending);
          markTurnTfFailed();
        }
        return;
      }
      if (outcome.outcome !== "ok") {
        markTurnTfFailed();
        restoreBoard();
        for (const [code, original] of selectedReasons) {
          if ((stoppedByPerson || recalled) && code === "message" && !runner.messages.length) continue;
          if (code === "mail" && !runner.mail.length) continue;
          const reason = code === "routine" ? pending.find(([key]) => key === code)?.[1] : original;
          if (!reason) continue;
          const existing = runner.pending.get(code);
          if (!existing) runner.pending.set(code, reason);
          else if (code === "routine") {
            // 턴 중 새 루틴이 깨웠어도 이미 소비한 일회성의 실패 시도를 잃지 않는다.
            existing.routines = [...new Map([...(reason.routines ?? []), ...(existing.routines ?? [])].map((attempt) => [attempt.id, attempt])).values()];
          }
        }
        if (!stoppedByPerson && !recalled) runner.messages.unshift(...messages);
        const code = outcome.error ?? "turn_failed";
        if (runner.turnStopRequested || recalled) {
          // 중지는 실패 재시도가 아니다. 건넨 사람 입력은 소비하고, 미배달 입력·mail·깨움만 다음 새 사건에 함께 싣는다.
          // 단, 중지 중 런타임 세션이 이미 종료됐거나 오류로 끝난 경우 다음 턴이 죽은 세션을 재사용하지 않게 교체한다.
          if (outcome.outcome === "error" || !session.isAlive()) {
            if (runner.resident.session === session) await runner.resident.close();
            runner.resident.rotateNext ??= "replaced";
          }
          runner.resident.resetRetry();
          if (!runner.runtimeTurnActive) {
            setPhase(runner, "idle");
            scheduleRoutines(runner);
          }
          return;
        }
        if (outcome.outcome === "error") {
          // 막힌 메시지 격리 — 다시 보내도 성공할 수 없는 입력 오류이거나, 새 세션에서도 같은 배치가 실패했다.
          const lead = messages[0];
          const repeatedOnFallback = lead !== undefined && failureFallback && runner.failedBatch === lead.seq && BATCH_POISON_FAILURES.has(code);
          if (lead && (INPUT_POISON_FAILURES.has(code) || repeatedOnFallback)) {
            isolateMessage(runner, lead, code, outcome.detail);
            return;
          }
          // 실패한 배치의 선두 — 격리 판정과 「실패한 메시지 건너뛰기」가 같은 자리를 본다.
          runner.failedBatch = lead?.seq ?? null;
          if (code === "session_disposed" || code === "session_failed") await runner.resident.close();
          else runner.resident.failed(code, outcome.compactionFailed);
        }
        if (CLI_CAUSE_FAILURES.has(code)) { settleCliFailure(runner, code, outcome.detail, messages.map((message) => message.seq)); return; }
        scheduleRetry(runner, code, outcome.detail);
        return;
      }
      if (runner.messages.length) wake(runner, "message");
      if (runner.mail.length) wake(runner, "mail");
      // TF 초과분(글자 상한에 잘린 말)은 다음 턴에 싣는다. 연쇄 제한으로 멈춘 TF의 남은 말은 깨우지 않는다.
      if (tfWakeable(runner.commodoreId)) wake(runner, "taskforce");
      runner.resident.resetRetry();
      turnSucceeded = true;
      if (!runner.runtimeTurnActive) {
        setPhase(runner, "idle");
        scheduleRoutines(runner);
      }
    }, () => {
      if (runner.runtimeTurnDone) {
        const nextDone = runner.runtimeTurnDone;
        void runner.resident.drain(async () => { await nextDone; }, () => afterRuntimeTurn(runner));
        return;
      }
      const stoppedTurn = runner.turnStopRequested;
      const postStopMessage = runner.postStopMessageArrived;
      runner.turnStopRequested = false;
      runner.postStopMessageArrived = false;
      if (runner.turnDelegation?.recalled) dropLifecycleOnly(runner);
      runner.turnDelegation = null;
      if (activeSession && !activeSession.isAlive()) {
        if (runner.resident.session === activeSession) void runner.resident.close();
        runner.resident.rotateNext ??= "replaced";
      }
      if (runner.queries.length) queueMicrotask(() => runQueries(runner));
      // 사람이 멈춘 턴의 기존 대기 입력은 남기되 즉시 되살리지 않는다. 중지 요청 이후 새로 도착한 사람 메시지가 있으면 정산 뒤 다음 턴을 예약한다.
      if ((stoppedTurn && !postStopMessage) || !pendingSize(runner) || runner.stopping || disposed || runner.phase === "retrying" || runner.phase === "error") {
        runner.immediateNext = false;
        // 일반 턴(조용한 TF 턴 제외)이 정상 종료되어 유휴 상태일 때만 1회 메모리 정리 자격을 본다.
        if (turnSucceeded && !turnQuiet && !stoppedTurn && !runner.queries.length && !pendingSize(runner) && !runner.stopping && !disposed && runner.phase === "idle") {
          void consolidator.onIdle(runner.commodoreId)?.finally(() => {
            if (!disposed && !runner.stopping) scheduleIdleReclaim(runner);
          });
        }
        scheduleIdleReclaim(runner);
        return;
      }
      // 격리 직후의 후속 메시지는 재시도 간격 없이 바로 다음 턴으로 넘긴다.
      if (runner.immediateNext) { runner.immediateNext = false; schedule(runner, 0, () => { void runTurn(runner); }); return; }
      scheduleTurn(runner);
    });
  };

  const noteOutcome = (runner: Runner, outcome: CommodoreTurnOutcome) => {
    runner.resident.finished();
    noteResidentUsage(runner, outcome.usage);
    // 교대 요약의 재료 — 이 턴의 보드 행위 수와 결말만. 내용은 사령관이 도구로 다시 읽는다.
    const at = new Date(now()).toISOString();
    runner.recentActions.push(`${at}: ${outcome.outcome}${outcome.error ? ` (${outcome.error})` : ""}, ${outcome.actions} board action${outcome.actions === 1 ? "" : "s"}`.slice(0, 200));
    if (runner.recentActions.length > RECENT_ACTIONS * 2) runner.recentActions.splice(0, runner.recentActions.length - RECENT_ACTIONS);
  };

  /**
   * 턴이 끝난 세션에서 범주별 문맥 내역을 다시 받아 방송한다. 응답이 느리거나(자식의 control 왕복) 못 받아도 턴은 이미 끝났다 —
   * 그 사이 세션이 바뀌었으면 낡은 값을 싣지 않는다. 얻지 못하면 직전 내역을 그대로 둔다(없는 값을 꾸미지 않는다).
   */
  const refreshContextDetail = (runner: Runner) => {
    const session = runner.resident.session;
    if (!session || runner.stopping || disposed) return;
    refreshResidentContext(runner, session, () => runner.resident.session === session && !disposed, () => publish(runner));
  };

  const coordinatesChanged = (runner: Runner) => {
    const coordinates = resolveCoordinates(runner.commodoreId);
    return !runner.resident.matches({
      model: coordinates.model, effort: coordinates.effort, speed: coordinates.speed?.speed,
      accountRevision: deps.accountRevision?.(coordinates.model) ?? 0, language: resolveLanguage(runner.commodoreId),
    });
  };

  /** clear 경계 뒤 최근 결말과 같은 턴의 성공한 보드 쓰기만 복원한다. 원시 대화는 읽지 않는다. */
  const restoreRecentActions = (id: string): string[] => {
    const results: string[] = [];
    let before: number | undefined;
    let chunks: CommodoreTranscriptEntry[][] = [];
    // 결과 12개를 포함하는 턴의 시작까지 읽는다. 파일 자체는 저장소의 4MiB 보관 상한 안이다.
    for (;;) {
      const page = deps.store.transcriptRead(id, { limit: MAX_TRANSCRIPT_PAGE, ...(before === undefined ? {} : { before }) });
      chunks.unshift([...page.entries]);
      if (!page.hasMore || chunks.flat().filter((entry) => entry.kind === "result").length > RECENT_ACTIONS) break;
      before = page.entries[0]?.seq;
      if (before === undefined) break;
    }
    let actions = 0;
    for (const entry of chunks.flat()) {
      if (entry.kind === "wake") actions = 0;
      else if (entry.kind === "tool" && entry.action && entry.ok !== false && BOARD_WRITE_TOOL_NAMES.has(entry.name)) actions += 1;
      else if (entry.kind === "result") {
        results.push(`${new Date(entry.at).toISOString()}: ${entry.outcome}${entry.error ? ` (${entry.error})` : ""}, ${actions} board action${actions === 1 ? "" : "s"}`.slice(0, 200));
        actions = 0;
      }
    }
    return results.slice(-RECENT_ACTIONS);
  };

  const wakeAnswer = (runner: Runner, id: string, question: string, delegationId?: string, taskforceId?: string) => {
    if (delegationId && !taskforceId) {
      runner.admiralAnswers.set(id, delegationId);
      wake(runner, "answered");
    } else {
      const detail = taskforceId
        ? `${askDetail(question)} (TaskForce ${taskforceId}; read with ask list and continue in that TaskForce via taskforce post)`
        : askDetail(question);
      wake(runner, "answered", { bump: true, detail });
    }
  };

  const start = (commodoreId: string, reason: WakeCode, wakeImmediately = true, carried?: CommodoreUnheardWakes | null) => {
    if (disposed || clears.has(commodoreId) || stops.has(commodoreId) || !canRun(commodoreId)) return;
    let runner = runners.get(commodoreId);
    if (runner && !runner.stopping) return;
    // 기동 자체는 깨움이 아니다 — 지난 종료가 듣지 못했다고 남긴 보드 깨움만 다시 본다. Clear 는 지우기 전에 읽어 건넨다.
    const unheard = carried !== undefined ? carried : unheardOf(commodoreId);
    runner = { commodoreId, contextDetail: null, resident: new ResidentSupervisor(now), queries: [], queryWakePending: false, queryActive: false, activeQuery: null, turnDelegation: null, savedPrimaryTurnDelegation: null, savedPrimaryCurrentTurn: null, recalledDelegations: new Set(), recalledIn: null, runtimeTurnActive: false, runtimeTurnDone: null, runtimeTurnRelease: null, runtimeTurnSession: null, sessionFirstTurn: false, errandsUnseen: false, phase: "idle", step: null, currentTurn: null, pending: new Map(), boardWakes: new Map(), messages: [], admiralAnswers: new Map(), mail: [], tfPosts: [], turnSent: new Set(), turnMessages: [], turnMail: [], failedBatch: null, cliUndelivered: new Set(), immediateNext: false, coalesce: null, routineScheduler: new ResidentRoutineScheduler(), stopping: false, turnStopRequested: false, postStopMessageArrived: false, lastInputTokens: 0, contextWindow: 0, compactAt: 0, recentActions: restoreRecentActions(commodoreId), board: null, stalledReported: new Set(), unheard: { codes: new Set(), ids: new Set(), all: false } };
    if (reason === "restart") runner.resident.rotateNext = "restarted";
    const current = runner;
    current.board = deps.board()?.watch(commodoreId, {
      delegationFor: (id, origin) => deps.store.route(commodoreId, id, origin),
      automatic: () => !current.stopping && canRun(commodoreId),
      wake: (code, input) => wake(current, code, input),
      forget: (objectiveId) => forgetStatus(current, objectiveId),
      stalledChanged: (ids) => { current.stalledReported = new Set(ids); publish(current); },
      unheard,
    }) ?? null;
    runners.set(commodoreId, runner);
    setPhase(runner, "idle");
    scheduleRoutines(runner);
    // 끊긴 빈 보드 알림은 Clear 뒤에도 다시 낸다 — 감시는 기동 때의 빈 보드를 들은 것으로 두므로 여기서 놓치면 다시 오지 않는다.
    if (unheard?.empty && runner.board?.empty()) wake(runner, "empty");
    // 재시작 자체는 깨움 이유가 아니다. 하던 일이 남았을 때만 깨운다 — 사람이 턴을 멈춘 뒤 새 턴이 없었으면 멈춘 채로 둔다.
    // Clear 로는 깨우지 않는다. 목록은 저장소에 남아 다음 세션 첫 턴에 실린다.
    const state = reason === "restart" ? deps.store.read(commodoreId) : null;
    if (state?.errands?.length && !state.errandsHeld) wake(runner, "errands", { count: state.errands.length });
    // Clear 뒤에는 기존 기록을 되살리지 않는다.
    if (!wakeImmediately) { if (reason === "message") requeueUndelivered(runner); return; }
    requeueUndelivered(runner);
    requeueMail(runner);
    requeueTaskforce(runner);
    // 자율 운영이 꺼진 동안 사람이 답한 질문 — 사령관이 아직 읽지 않았다.
    for (const ask of deps.store.read(commodoreId)?.asks ?? []) if (ask.settled?.outcome === "answered" && ask.readAt === undefined) wakeAnswer(runner, ask.id, ask.questions[0]?.text ?? ask.id, ask.admiralDelegationId, ask.taskforceId);
  };

  /**
   * 지난번 끌 때 「전달되지 않음」으로 남은 사람의 메시지를 대기열에 다시 싣는다 — 새 대화에서도 그 말을 잃지 않는다.
   * 이미지가 붙은 말은 끌 때 보관이 풀려 다시 싣지 못한다(그대로 「전달되지 않음」이다).
   */
  const mentionsOf = (entry: Extract<CommodoreTranscriptEntry, { kind: "message" }>) =>
    (entry.references ?? []).flatMap((ref) => ref.kind === "commodore" ? [{ id: ref.id, alias: ref.title }] : []);
  const formatMessagePrompt = (commodoreId: string, entry: Extract<CommodoreTranscriptEntry, { kind: "message" }>): string => {
    const objective = entry.threadObjectiveId ? deps.board()?.objective(commodoreId, entry.threadObjectiveId) : null;
    const threadObjective = entry.threadObjectiveId
      ? (objective && !objective.removed ? { id: objective.id, title: objective.title } : { id: entry.threadObjectiveId })
      : undefined;
    return messagePromptText({ ...entry, ...(threadObjective ? { threadObjective } : {}) });
  };

  const unheardOf = (commodoreId: string): CommodoreUnheardWakes | null => {
    try { return deps.store.transcriptUnheard(commodoreId); }
    catch { return null; }
  };

  const requeueMail = (runner: Runner) => {
    runner.mail.push(...deps.store.pendingReceived(runner.commodoreId));
    if (runner.mail.length) wake(runner, "mail");
  };

  const requeueUndelivered = (runner: Runner) => {
    let entries: readonly CommodoreTranscriptEntry[];
    try { entries = deps.store.transcriptRead(runner.commodoreId, { limit: MAX_TRANSCRIPT_PAGE }).entries; }
    catch { return; }
    const waiting = undeliveredMessageSeqs(entries);
    // 전달 대기 원본은 재시작을 넘지 못한다. 제독 위임 이미지는 받는 쪽 보존 사본이라 다시 싣는다.
    const messages = entries.flatMap((entry) => (entry.kind === "message" && waiting.has(entry.seq) && (!entry.attachments?.length || (entry.admiralDelegationId && entry.messageId)) ? [entry] : []));
    if (!messages.length) return;
    for (const entry of messages) runner.messages.push({ seq: entry.seq, ...(entry.admiralDelegationId ? { admiralDelegationId: entry.admiralDelegationId } : {}), text: formatMessagePrompt(runner.commodoreId, entry), ...(entry.threadObjectiveId ? { threadObjectiveId: entry.threadObjectiveId } : {}), mentions: mentionsOf(entry), ...(entry.attachments?.length && entry.messageId ? { messageId: entry.messageId, attachments: entry.attachments, imageBytes: entry.imageBytes } : {}) });
    record(runner, { kind: "requeued", seqs: messages.map((entry) => entry.seq) });
    wake(runner, "message");
  };

  const stop = (commodoreId: string, reason: string): Promise<void> => {
    const previous = stops.get(commodoreId);
    const runner = runners.get(commodoreId);
    if (!runner) return previous ?? Promise.resolve();
    if (previous) return previous;
    runner.stopping = true;
    consolidator.cancel(commodoreId, { clearManualQueue: true });
    runner.board?.dispose();
    clearCoalesce(runner); runner.routineScheduler.cancel();
    keepUnheard(runner, runner.pending);
    for (const queue of runner.boardWakes.values()) keepUnheard(runner, queue);
    runner.boardWakes.clear();
    runner.pending.clear();
    runner.nextWakeAt = undefined;
    for (const request of runner.queries.splice(0)) request.finish("commodore_unavailable");
    runner.resident.cancel("close");
    if (!runner.resident.inflight) setPhase(runner, "off", reason);
    const work = (async () => {
      try { await runner.resident.inflight; } catch { /* 턴 결말은 세션이 삼킨다 */ }
      try { await runner.resident.reclaiming; } catch { /* 유휴 회수 오류는 이미 삼킨다 */ }
      runner.board?.dispose();
      // 세션이 아직 읽지 않은 주입 메시지도 폐기 전에 보존한다. dispose 뒤의 SDK 사건은 세션이 받지 않는다.
      runner.messages.push(...runner.resident.hosted.values());
      runner.resident.hosted.clear();
      runner.messages.sort((a, b) => a.seq - b.seq);
      const undelivered = takeUndelivered(runner);
      for (let index = 0; index < undelivered.length; index += MAX_TRANSCRIPT_PAGE) record(runner, { kind: "undelivered", seqs: undelivered.slice(index, index + MAX_TRANSCRIPT_PAGE) });
      // stopped 바로 앞에 둔다 — 다음 기동은 마지막 stopped 앞의 이 줄만 읽는다.
      const { codes, ids, all } = runner.unheard;
      if (codes.size) record(runner, { kind: "unheard", codes: [...codes], ...(ids.size && ids.size <= MAX_SCOPE_ITEMS ? { objectiveIds: [...ids] } : {}), ...(all || ids.size > MAX_SCOPE_ITEMS ? { all: true as const } : {}) });
      record(runner, { kind: "session", event: "stopped", reason });
      await runner.resident.close();
      await consolidator.stop(commodoreId);
      // 정지·종료 뒤에도 대기·진행 중 보호는 유지한 채 초과분을 회수한다.
      try { deps.store.images.trim(commodoreId); } catch { /* 다음 정리에 다시 거둔다. */ }
      setPhase(runner, "off", reason);
    })().finally(() => {
      if (runners.get(commodoreId) === runner) runners.delete(commodoreId);
      if (stops.get(commodoreId) === work) stops.delete(commodoreId);
      // 종료하는 동안 실행 조건이 돌아왔으면 이전 세션을 거둔 뒤 시작한다.
      if (!disposed && !clears.has(commodoreId) && canRun(commodoreId)) start(commodoreId, "started");
    });
    stops.set(commodoreId, work);
    return work;
  };

  const sync = (reason: WakeCode = "started") => {
    if (disposed) return;
    const wanted = new Set<string>();
    for (const commodoreId of deps.store.availableCommodores()) if (canRun(commodoreId)) wanted.add(commodoreId);
    for (const commodoreId of runners.keys()) {
      if (!canRun(commodoreId)) void stop(commodoreId, "experiment or board unavailable");
    }
    for (const commodoreId of wanted) {
      // 제독을 끈 뒤에도 이미 물은 질문과 아직 읽지 않은 답을 직접 대화에서 잇는다.
      deps.store.refreshAskRoutes(commodoreId);
      start(commodoreId, reason);
    }
  };

  // 설명·메시지·좌표 — 저장소 사건이 깨움 이유다.
  cleanups.push(deps.store.subscribe((event, meta) => {
    let runner = runners.get(event.commodoreId);
    if (event.op === "state") {
      if (event.change === "created") { sync(); return; }
      if (!runner) return;
      if (event.change === "routines") { scheduleRoutines(runner); return; }
      if (event.change === "asks") {
        for (const ask of event.state.asks ?? []) {
          if (!runner.admiralAnswers.has(ask.id) || ask.readAt !== undefined || ask.settled?.outcome !== "answered") continue;
          if (ask.admiralDelegationId) runner.admiralAnswers.set(ask.id, ask.admiralDelegationId);
          else if (runner.admiralAnswers.delete(ask.id)) wakeAnswer(runner, ask.id, ask.questions[0]?.text ?? ask.id);
        }
        scheduleIdleReclaim(runner);
        return;
      }
      if (event.change === "description") {
        // 설명 본문이 시스템 프롬프트에 실리므로 깨움 여부(meta.wake)와 무관하게 다음 턴을 새 세션으로 연다.
        runner.resident.rotateNext ??= "replaced";
        if (meta?.wake !== false) wake(runner, "description", { detail: `rev ${event.state.description.rev}` });
        return;
      }
      if (event.change === "coordinates") { runner.resident.rotateNext ??= "replaced"; }
      return;
    }
    // 사람이 사령관의 질문에 답했다 — 답은 asks 도구로 읽는다(깨움 문장에는 싣지 않는다).
    if (event.op === "transcript" && event.entry.kind === "ask-answered" && runner) {
      const { askId, answers } = event.entry;
      const ask = deps.store.read(event.commodoreId)?.asks?.find((item) => item.id === askId);
      wakeAnswer(runner, askId, answers[0]?.question ?? askId, ask?.admiralDelegationId, ask?.taskforceId);
      return;
    }
    if (event.op === "transcript" && event.entry.kind === "sent" && event.entry.ok && runner?.phase === "turn" && !runner.queryActive) runner.turnSent.add(event.entry.to.id);
    if (event.op === "transcript" && event.entry.kind === "received") {
      // 새 실행기는 기록에서 복원하므로 현재 사건을 중복해서 넣지 않는다.
      if (!runner) { start(event.commodoreId, "mail"); return; }
      if (!runner.stopping) { runner.mail.push(event.entry); wake(runner, "mail"); }
      return;
    }
    if (event.op === "transcript" && event.entry.kind === "message") {
      consolidator.cancel(event.commodoreId);
      // 첫 메시지가 실행기를 세울 때도 같은 사건 감시 경계를 쓴다.
      if (!runner) { start(event.commodoreId, "message", false); runner = runners.get(event.commodoreId); }
      if (!runner) return;
      const { entry } = event;
      const text = formatMessagePrompt(runner.commodoreId, entry);
      const message: QueuedMessage = { seq: entry.seq, text, ...(entry.admiralDelegationId ? { admiralDelegationId: entry.admiralDelegationId } : {}), ...(entry.threadObjectiveId ? { threadObjectiveId: entry.threadObjectiveId } : {}), mentions: mentionsOf(entry), ...(entry.messageId ? { messageId: entry.messageId, attachments: entry.attachments, imageBytes: entry.imageBytes } : {}) };
      // 턴이 돌고 있으면 그 턴에 건넨다 — 다음 도구 경계에서 같은 턴이 읽는다. 이미지가 붙은 말은 보관·예산을 지는 다음 턴에 싣는다.
      const id = `m${entry.seq}`;
      if (!runner.queryActive && !runner.runtimeTurnActive && !message.admiralDelegationId && !runner.turnMessages[0]?.admiralDelegationId && !runner.admiralAnswers.size && !message.messageId && runner.phase === "turn" && !runner.stopping && !runner.turnStopRequested
        && !runner.resident.rotateNext && !coordinatesChanged(runner) && runner.resident.steer(id, message, (session, inputId) =>
          session.steer(text, inputId, entry.threadObjectiveId ? { threadObjectiveId: entry.threadObjectiveId } : undefined))) return;
      runner.messages.push(message);
      if (runner.turnStopRequested && !runner.stopping) runner.postStopMessageArrived = true;
      wake(runner, "message");
    }
  }));

  // TaskForce 원장 사건 — Console이 유일한 쓰는 쪽이라 잠금 없이 읽는다. 도는 턴에는 절대
  // steer하지 않고 다음 턴 이유에만 모은다. 연쇄 제한으로 멈춘 TF는 깨우지 않는다.
  if (deps.taskforce) cleanups.push(deps.taskforce.subscribe((event) => {
    if (disposed) return;
    const taskforce = deps.taskforce!;
    // 함대 콘솔로 옮긴 방의 판단은 새 방으로 이어진다.
    if (event.op === "taskforce-removed" && event.moved) return;
    if (event.op === "taskforce-removed") { tfJudging.delete(event.taskforceId); tfOutcomes.delete(event.taskforceId); return; }
    if (event.op === "taskforce-state") { pruneTfJudging(event.taskforceId, event.state.members); return; }
    if (event.op !== "taskforce-ledger") return;
    const { entry } = event;
    // 보드 쓰기 묶음은 렌더용 — 깨우지도 chain에 세지도 않는다.
    if (entry.actions?.length && !entry.text) return;
    let state: TaskforceState | null = null;
    try { state = taskforce.read(event.taskforceId); } catch { return; }
    if (!state) return;
    // 말한 성원은 판단이 끝났다.
    const speaker = entry.speaker.kind === "commodore" ? entry.speaker.commodoreId : undefined;
    if (speaker) recordTfOutcome(event.taskforceId, speaker, "spoke", runners.get(speaker)?.tfJudgedSeqs?.get(event.taskforceId)?.at(-1));
    const paused = state.chain.paused;
    const targets = new Set<string>();
    // 사람 발언: 지목이 있으면 지목된 성원만, 없으면 전원.
    // 사령관 발언: 지목(to)된 성원만 깨운다 — 빈 지목(to: "none")은 아무도 깨우지 않는다.
    const mentioned = new Set(entry.mentions.filter((id) => state!.members.includes(id) && id !== speaker));
    if (entry.speaker.kind === "person" || entry.speaker.kind === "admiral") {
      for (const member of state.members) if (!mentioned.size || mentioned.has(member)) targets.add(member);
    } else if (entry.speaker.kind === "commodore") {
      if (!paused) for (const member of mentioned) targets.add(member);
    } else if (entry.speaker.code === "chain-resumed" && !paused && entry.replyTo !== undefined) {
      // 깨움만 보낸다. 판단 턴에는 재개 기록 대신 원래 지목과 그 인용이 실린다.
      for (const member of mentioned) if ((state.readSeq[member] ?? Infinity) < entry.replyTo) targets.add(member);
    }
    // 앞선 지목으로 이미 판단 중이어도 이번 발언을 함께 받는 성원끼리는 서로 기다리지 않는다.
    const blockers = new Set<string>();
    for (const [member, status] of tfJudging.get(event.taskforceId) ?? []) {
      if (status.blocksPeers) blockers.add(member);
    }
    for (const member of targets) blockers.delete(member);
    const tfKind = entry.speaker.kind === "person" || entry.speaker.kind === "admiral" ? "person" : entry.speaker.kind === "commodore" ? "commodore" : null;
    // 재개 기록은 원래 지목을 전달한다. 대기와 턴 종료 모두 그 원문의 번호를 기준으로 삼는다.
    const requestSeq = entry.speaker.kind === "system" && entry.speaker.code === "chain-resumed" ? entry.replyTo ?? entry.seq : entry.seq;
    for (const member of targets) {
      judgingAdd(event.taskforceId, member, requestSeq);
      const runner = runners.get(member);
      if (!runner || runner.stopping) continue;
      wake(runner, "taskforce", tfKind ? { tf: { kind: tfKind, taskforceId: event.taskforceId, blockers } } : {});
    }
    // 같은 턴에 말한 기록 — 성공한 턴이 보드 쓰기 묶음을 그 말 아래에 덧붙인다.
    if (entry.speaker.kind === "commodore") {
      const runner = runners.get(entry.speaker.commodoreId);
      // 같은 턴에 끊겼다 이어져 이제야 적힌 말이면 이미 세어 두었다.
      const queued = runner?.tfPosts.findIndex((post) => post.after && post.taskforceId === event.taskforceId) ?? -1;
      if (queued >= 0) runner!.tfPosts.splice(queued, 1);
      if (runner?.phase === "turn" && !runner.queryActive) runner.tfPosts.push({ taskforceId: event.taskforceId, seq: entry.seq });
    }
  }));

  /** 듣지 못한 보드 깨움을 모은다 — 목표를 가리키지 않는 이유(보드에서 다시 세는 대기 수)는 다음 기동이 모든 대기를 다시 보게 한다. */
  const keepUnheard = (runner: Runner, reasons: Iterable<readonly [WakeCode, PendingReason]>) => {
    for (const [code, reason] of reasons) {
      if (!UNHEARD_CODES.has(code)) continue;
      runner.unheard.codes.add(code);
      if (code === "empty") continue;
      const ids = [...(reason.ids?.keys() ?? [])];
      if (!ids.length) runner.unheard.all = true;
      for (const id of ids) runner.unheard.ids.add(id);
    }
  };
  /** 사람이 돌려받은 목표 — 아직 턴에 실리지 않은 그 목표의 상태·정체 사유(맡김 포함)를 걷는다. 남은 것이 없으면 사유째 내린다. */
  const forgetStatus = (runner: Runner, objectiveId: string) => {
    const queue = runner.boardWakes.get(objectiveId);
    if (!queue) return;
    queue.delete("status");
    queue.delete("stalled");
    queue.delete("settled");
    if (!queue.size) runner.boardWakes.delete(objectiveId);
  };

  /** 위임을 거둬 세션 수명주기 표식만 남았다. 단독으로는 깨울 이유가 아니므로 빈 턴을 열지 않게 걷는다. */
  const dropLifecycleOnly = (runner: Runner) => {
    if ([...runner.pending.keys()].every((code) => SESSION_LIFECYCLE_CODES.has(code))) runner.pending.clear();
  };
  /** 거둔 요청이 지금 세션의 문맥에 남는다. 다음 턴이 잇지 않게 알릴 말로 세운다. */
  const noteRecalled = (runner: Runner, request: string) => {
    const session = runner.resident.session;
    if (!session) return;
    const earlier = runner.recalledIn?.session === session ? runner.recalledIn.requests : [];
    runner.recalledIn = { session, requests: [...new Set([...earlier, delegationHeadline(request).slice(0, 120)])] };
  };
  /** 거두고 남은 일이 있으면 잇고, 없으면 쉰다. 재시도를 기다리는 다른 일은 그 간격을 지킨다. */
  const settleRecall = (runner: Runner) => {
    if (runner.stopping || runner.resident.inflight) return;
    dropLifecycleOnly(runner);
    if (!pendingSize(runner)) {
      if (runner.phase === "retrying") { runner.resident.resetRetry(); runner.nextWakeAt = undefined; setPhase(runner, "idle"); scheduleRoutines(runner); }
      scheduleIdleReclaim(runner);
    } else if (runner.phase === "idle" && !runner.coalesce) scheduleTurn(runner);
  };
  /** 지난 종료가 「전달되지 않음」으로 남긴 위임 — 닫지 않으면 다음 기동이 다시 싣는다. */
  const closeUndelivered = (commodoreId: string, delegationId: string, messageSeq?: number): "queued" | "none" => {
    const undelivered = messageSeq !== undefined && undeliveredMessageSeqs(deps.store.delegationEntries(commodoreId, delegationId, messageSeq)).has(messageSeq);
    // 턴은 마쳤지만 동료의 답을 기다리는 위임도 기록에서 닫는다. 다시 켠 뒤에 온 답이 거둔 일을 잇지 않는다.
    const seq = undelivered ? messageSeq : deps.store.unfinishedDelegation(commodoreId, delegationId)?.seq;
    if (seq === undefined) return "none";
    deps.store.transcriptAppend(commodoreId, { kind: "skipped", admiralDelegationId: delegationId, seqs: [seq], code: RECALLED });
    return undelivered ? "queued" : "none";
  };

  if (deps.subscribeExperiments) cleanups.push(deps.subscribeExperiments(() => sync("started")));

  return {
    replaceSessionNext(commodoreId) {
      const runner = runners.get(commodoreId);
      if (runner) runner.resident.rotateNext ??= "replaced";
    },
    acceptsMessage: (commodoreId) => !disposed && !clears.has(commodoreId) && !stops.has(commodoreId) && canRun(commodoreId),
    enqueueAdmiralQuery(commodoreId, request) {
      if (disposed || clears.has(commodoreId) || stops.has(commodoreId) || !canRun(commodoreId)) throw new Error("commodore_unavailable");
      start(commodoreId, "started");
      const runner = runners.get(commodoreId);
      if (!runner || runner.stopping) throw new Error("commodore_unavailable");
      consolidator.cancel(commodoreId);
      runner.queries.push(request);
      // 제독이 접수한 질문을 원장에 기록한 뒤 비동기로 깨운다.
      queueMicrotask(() => runQueries(runner));
    },
    cancelAdmiralQuery(commodoreId, queryId) {
      const runner = runners.get(commodoreId);
      const waiting = runner?.queries.findIndex(({ query }) => query.queryId === queryId) ?? -1;
      if (!runner) return;
      if (waiting >= 0) { for (const request of runner.queries.splice(waiting, 1)) request.finish("query_cancelled"); return; }
      if (runner.activeQuery?.id !== queryId) return;
      runner.activeQuery.cancelled = true;
      runner.resident.session?.cancel();
    },
    recallDelegation(commodoreId, delegationId, messageSeq) {
      const runner = runners.get(commodoreId);
      for (const ask of deps.store.read(commodoreId)?.asks ?? []) {
        // TaskForce 방에서 한 질문은 방의 것이다.
        if (ask.admiralDelegationId !== delegationId || ask.taskforceId) continue;
        if (!ask.settled) deps.store.askWithdraw(commodoreId, ask.id);
        else if (ask.settled.outcome === "answered" && ask.readAt === undefined) deps.store.askRead(commodoreId, [ask.id]);
        runner?.admiralAnswers.delete(ask.id);
      }
      deps.store.errandsRecall(commodoreId, delegationId);
      if (!runner) return closeUndelivered(commodoreId, delegationId, messageSeq);
      runner.recalledDelegations.add(delegationId);
      if (!runner.admiralAnswers.size && !runner.pending.get("answered")?.count) runner.pending.delete("answered");
      const matchedDelegation = runner.turnDelegation?.id === delegationId
        ? runner.turnDelegation
        : runner.savedPrimaryTurnDelegation?.id === delegationId
          ? runner.savedPrimaryTurnDelegation
          : null;
      if (matchedDelegation) {
        matchedDelegation.recalled = true;
        if (runner.phase === "turn") {
          const order = deps.store.delegationEntries(commodoreId, delegationId, 0).find((entry) => entry.kind === "message");
          if (order?.kind === "message") noteRecalled(runner, order.text);
          // 사람이 이미 멈춘 턴이면 그 뜻(남은 일도 쉬기)을 바꾸지 않는다.
          if (!runner.turnStopRequested) {
            runner.turnStopRequested = true;
            runner.postStopMessageArrived = true;
            runner.resident.cancel();
          }
          return "running";
        }
      }
      // 턴은 끝났지만 위임은 끝나지 않았다. 전달하지 않았거나 이미 끝난 위임은 여기 걸리지 않는다.
      const unfinished = deps.store.unfinishedDelegation(commodoreId, delegationId);
      if (unfinished) noteRecalled(runner, unfinished.request);
      const at = runner.messages.findIndex((message) => message.admiralDelegationId === delegationId);
      const message = runner.messages[at];
      if (!message) {
        settleRecall(runner);
        return closeUndelivered(commodoreId, delegationId, messageSeq);
      }
      // 이 위임의 실패로 재시도를 기다리던 중이면 그 대기도 함께 걷는다.
      if (at === 0 && !runner.resident.inflight && !runner.stopping && (runner.phase === "retrying" || runner.phase === "error")) isolateMessage(runner, message, RECALLED);
      else {
        runner.messages.splice(at, 1);
        releaseMessages(runner, [message]);
        runner.cliUndelivered.delete(message.seq);
        if (message.messageId) { try { deps.store.images.trim(commodoreId); } catch { /* 다음 정리가 다시 거둔다. */ } }
        record(runner, { kind: "skipped", ...skippedOf(message), seqs: [message.seq], code: RECALLED });
        if (!runner.messages.length) runner.pending.delete("message");
      }
      settleRecall(runner);
      return "queued";
    },
    status(commodoreId) {
      const runner = runners.get(commodoreId);
      return runner ? statusOf(runner) : null;
    },
    coordinates(commodoreId) {
      if (deps.store.read(commodoreId) === null) return null;
      const resolved = resolveCoordinates(commodoreId);
      return resolved.model ? { model: resolved.model, ...(resolved.effort ? { effort: resolved.effort } : {}) } : null;
    },
    async speechCoordinates(commodoreId) {
      if (disposed || !canRun(commodoreId)) return null;
      return pinnedCoordinates(commodoreId);
    },
    async retry(commodoreId) {
      const runner = runners.get(commodoreId);
      if (!runner || (runner.phase !== "retrying" && runner.phase !== "error")) throw new Error("commodore_not_retrying");
      runner.resident.cancelRetry();
      runner.nextWakeAt = undefined;
      wake(runner, "retry");
      clearCoalesce(runner);
      await runTurn(runner);
    },
    async retryNewSession(commodoreId) {
      const runner = runners.get(commodoreId);
      if (!runner || (runner.phase !== "retrying" && runner.phase !== "error")) throw new Error("commodore_not_retrying");
      // 막힌 세션만 바꾼다 — 기록·설정·대화 전체는 그대로다.
      runner.resident.rotateNext = "replaced";
      runner.resident.cancelRetry();
      runner.nextWakeAt = undefined;
      wake(runner, "retry");
      clearCoalesce(runner);
      await runTurn(runner);
    },
    async skipFailed(commodoreId) {
      const runner = runners.get(commodoreId);
      if (!runner || (runner.phase !== "retrying" && runner.phase !== "error")) throw new Error("commodore_not_retrying");
      // 재시도를 기다리는 실패 메시지 한 건만 건너뛴다 — 뒤의 정상 메시지는 다음 턴이 읽는다.
      const failed = runner.failedBatch !== null ? runner.messages.find((message) => message.seq === runner.failedBatch) : undefined;
      const lead = failed ?? runner.messages[0];
      if (!lead) throw new Error("commodore_not_retrying");
      isolateMessage(runner, lead, runner.reason ?? "turn_failed");
    },
    async stopTurn(commodoreId) {
      consolidator.cancel(commodoreId, { clearManualQueue: true });
      const runner = runners.get(commodoreId);
      if (!runner || runner.stopping || runner.phase !== "turn") {
        await consolidator.stop(commodoreId);
        return;
      }
      if (!runner.turnStopRequested) {
        runner.turnStopRequested = true;
        runner.postStopMessageArrived = false;
        holdErrands(commodoreId, true);
        runner.resident.cancel();
      }
      await runner.resident.inflight;
      await consolidator.stop(commodoreId);
    },
    clear(commodoreId) {
      const pending = clears.get(commodoreId);
      if (pending) return pending;
      if (disposed) return Promise.reject(new Error("commodore_inactive"));
      let carried: CommodoreUnheardWakes | null = null;
      const work = (async () => {
        await stop(commodoreId, "cleared");
        // 새 문맥 — 제품 기록을 지우므로 다음 세션에는 요약도 없다. 끊긴 턴이 듣지 못한 보드 깨움만 지우기 전에 건진다.
        carried = unheardOf(commodoreId);
        deps.store.transcriptClear(commodoreId);
      })().finally(() => {
        clears.delete(commodoreId);
        if (!disposed && canRun(commodoreId)) start(commodoreId, "started", false, carried);
      });
      clears.set(commodoreId, work);
      return work;
    },
    async stopForDeletion(commodoreId) {
      await stop(commodoreId, "deleted");
      await clears.get(commodoreId);
    },
    sync,
    taskforceJudging: { read: readJudging, report: reportJudging },
    taskforceBusy: (taskforceId: string) => [...runners.values()].some((runner) => !!runner.tfJudgedSeqs?.get(taskforceId)?.length),
    requeueTaskforces(commodoreIds) {
      for (const id of commodoreIds) { const runner = runners.get(id); if (runner && !runner.stopping) requeueTaskforce(runner); }
    },
    noteProposal(commodoreId, kind, outcome) {
      const runner = runners.get(commodoreId);
      if (!runner) return;
      wake(runner, kind, { bump: true, detail: outcome });
    },
    consolidateMemory(commodoreId) {
      return consolidator.requestManual(commodoreId);
    },
    async dispose() {
      disposed = true;
      for (const cleanup of cleanups.splice(0)) cleanup();
      await Promise.all([consolidator.dispose(), ...clears.values(), ...stops.values(), ...[...runners.keys()].map((commodoreId) => stop(commodoreId, "Console stopping"))]);
    },
  };

}

function failureCode(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "authentication-required") return "agent_signed_out";
  if (message === "agent_host_disposed") return "session_failed";
  if (/model/i.test(message)) return "model_unavailable";
  return safeErrorCode(message, fallback);
}
