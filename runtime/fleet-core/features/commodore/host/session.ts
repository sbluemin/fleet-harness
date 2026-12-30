import { residentFailureCode } from "../../execution/host/agent/resident-supervisor.js";
import { randomUUID } from "node:crypto";
import { openUIFeedbackNote } from "@fleet-console/openui/feedback";
import { residentPluginWorkspace, type ResolvedPlugin } from "./plugins.js";
import { catalogModelRuntime, type ModelSpeedChoice } from "@fleet-console/models";
import type { AgentWorkStep } from "../../execution/host/agent/types.js";
import { createChatStepReporter, type ChatStepReporter } from "../../execution/host/agent/chat-step.js";
import { createResidentEvents, residentToolName } from "../../execution/host/agent/resident-events.js";
import type { CommodoreToolTheater, CommodoreToolsOptions } from "./tools.js";
import type { AgentContextBreakdown, AgentEffort, AgentEvent, AgentInputBlock, AgentUsage } from "../../execution/shared/agent.js";
import type { ConsoleResidentAgentHost, ConsoleResidentSession } from "../../execution/host/agent/console-resident.js";
import type { McpServerTools } from "../../execution/shared/admiral-mcp.js";
import type { ConsoleMcpTool } from "../../execution/shared/tools.js";
import type { AgentToolGroup } from "../../execution/shared/agent.js";

import { ADMIRAL_DELEGATION_MARK, QUIET_TURN_MARK, TASKFORCE_MARK, aliasNote, commodoreSystemPrompt, delegationNote, errandNote, memoryNote, messageNote, replacementNote, wakeNote, type CommodoreLanguage, type CommodoreVoice } from "./prompt.js";
import type { CommodoreStore } from "./store.js";
import { COMMODORES_TOOL_NAMES, ERRAND_TOOL, FLEET_COMMODORE_TOOL_GROUP } from "@fleet-console/protocol/features/commodore/shared/tool-names";
import { createCommodoreTools, type CommodoreTaskforceLedger } from "./tools.js";
import type { TaskforceRefRegistry } from "./taskforce-refs.js";
import type { MemoryConsolidationRequestResult } from "./memory-consolidation-types.js";
import { MAX_SCOPE_ITEMS, MAX_TRANSCRIPT_DETAIL, MAX_TRANSCRIPT_TEXT, type CommodoreDelegationReport, type CommodoreErrand, type CommodoreLiveEvent, type CommodoreReport, type CommodoreReportObjective, type CommodoreReportObjectiveState, type CommodoreTranscriptEntry, type CommodoreTranscriptInput, type CommodoreTranscriptTurnMeta, type CommodoreTurnSource } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { createReportMarkerParser, type ReportMarkerEvent, type ReportMarkerParser } from "@fleet-console/protocol/features/commodore/shared/report-markers";
import { mergeReportObjectiveState, removeReportObjective, reportObjectiveStateForAction, upsertReportObjective } from "@fleet-console/protocol/features/commodore/shared/report-objectives";

/** 사령관 세션 — Console 내부 상주 자식을 매번 새 대화로 연다. 제품 기록·기억만 다음 세션으로 이어진다. */

/** 세션이 여는 좌표 — `model`은 Agent SDK wire id다. 강도를 받지 않는 모델이면 강도가 없다. */
export interface CommodoreSessionCoordinates {
  readonly model: string;
  readonly effort?: AgentEffort;
  /** 대화를 요약해 이어 갈 문맥 토큰 — 세션이 열릴 때 정해진다. */
  readonly compactAt?: number;
  /** 사람이 고른 속도(일반·Fast·Ultrafast) — 그 모델 요청에만 Model catalog 설정보다 앞선다. 없으면 설정을 따른다. */
  readonly speed?: ModelSpeedChoice;
}

export interface CommodoreSessionOptions {
  readonly theaters?: () => readonly CommodoreToolTheater[];
  readonly commodoreId: string;
  readonly cwd: string;
  readonly theaterLabel: string;
  /** 사람이 기록을 읽는 언어 — 베이스 프롬프트의 사실 한 줄. */
  readonly language?: CommodoreLanguage;
  /** 진급 사령관의 응답 말투 — 세션을 열 때 한 번 읽힌다. 없으면 기본 말투다. */
  readonly voice?: CommodoreVoice;
  readonly theaterRoot: string;
  readonly agent: ConsoleResidentAgentHost;
  readonly store: CommodoreStore;
  readonly coordinates: CommodoreSessionCoordinates;
  /** 이 Theater 에 묶인 보드 도구 — objectives 서버가 행위자를 사령관으로 고정해 만든 목록·목표 화면 도구. action 선언(actionSchema)으로 쓰기를 가른다. */
  readonly boardTools: readonly ConsoleMcpTool[];
  /** 호스트가 사령관 세션에만 싣는 모델 도구 묶음(`fleet-models`). 없으면 싣지 않는다. */
  readonly modelTools?: AgentToolGroup;
  /** 호스트가 이 사령관에 묶어 준 플러그인 MCP 서버(`ctx.host.admiralMcp.bindCommodore`) — 서버 이름 그대로 도구 그룹이 된다. */
  /** 세션을 여는 순간 이 사령관이 고른 플러그인 — 로컬 경로와 호스트가 대신 여는 MCP 선언. */
  readonly plugins?: () => readonly ResolvedPlugin[];
  /** 이 Theater 의 목표 — 사람에게 묻는 질문이 가리킬 목표를 확인한다. */
  readonly objective?: CommodoreToolsOptions["objective"];
  /** 턴 중 라이브 사건 — 저장하지 않고 방송만 한다. */
  readonly onLive?: (event: CommodoreLiveEvent) => void;
  /**
   * 도는 턴 안에서 지금 하는 일의 계열 — 지휘관과 같은 표·같은 의미(생각 공백·턴 종료 초기화)다.
   * 감독자가 `run.step`에 실어 기록을 열지 않는 표면까지 방송한다. 없으면 세지 않는다.
   */
  readonly onStep?: (step: AgentWorkStep | null) => void;
  /** 다음 깨움에만 실을 진단 — 공개 사건·원장이 아닌 호스트 내부 전달이다. */
  readonly onOpenUIFeedback?: (note: string | null) => void;
  /** `steer` 로 건넨 말의 행방 — 도는 턴이 집었다(started) 또는 모델에 닿지 못했다(cancelled). id 는 건넬 때 준 그대로다. */
  readonly onInput?: (event: { readonly id: string; readonly state: "started" | "cancelled" }) => void;
  /** 자식의 백그라운드 작업(예: Bash `run_in_background`) 활성이 바뀌었다 — 유휴 회수·교대 보호에 쓴다. */
  readonly onBackgroundTasks?: (active: boolean) => void;
  /** 런타임이 스스로 연 턴(백그라운드 완료·늦게 집힌 steer)의 시작과 끝. `blocked: true`를 돌려주면 도구와 기록을 막고 즉시 중단한다. */
  readonly onRuntimeTurn?: (
    event:
      | { readonly phase: "started"; readonly turnId: string; readonly admiralDelegationId?: string; readonly recalled?: true; readonly preemptingPrimary?: true; readonly source: CommodoreTurnSource }
      | { readonly phase: "ended"; readonly turnId: string; readonly outcome: CommodoreTurnOutcome; readonly blocked?: true; readonly resumingPrimary?: true },
  ) => { readonly blocked?: true } | void;
  /** 거둔 제독 위임인지 확인 — 출처가 섞인 자동 턴에 거둔 위임이 끼어 있어도 도구·보고를 막는다. */
  readonly isDelegationRecalled?: (delegationId: string) => boolean;
  /** 런타임 세션이 종료·폐기됐다 — 이후 턴이 죽은 세션을 재사용하지 않게 알린다. */
  readonly onSessionEnded?: () => void;
  readonly now?: () => number;
  /** 속한 TaskForce 원장 — 판단 턴의 taskforce 말하기와 conversation 읽기에 닿는다. */
  readonly taskforce?: CommodoreTaskforceLedger;
  /** 세션 단위 TaskForce·성원 짧은 참조 레지스트리. */
  readonly taskforceRefs?: TaskforceRefRegistry;
  /** 설명 변경 제안. 없으면 그 제안 도구를 싣지 않는다. */
  readonly proposals?: import("./description-proposals.js").CommodoreDescriptionProposals;
  /** 사령관 대화 턴에서 수동 메모리 정리를 다음 유휴 기회에 예약한다. */
  readonly requestMemoryConsolidation?: () => MemoryConsolidationRequestResult;
  /**
   * Console의 로컬 오류 로그(`errors.jsonl`) 포트 — 호스트(조립부)가 건넨다.
   * 턴 실패의 원문은 여기 남고 화면에는 안전한 1줄 요약만 간다. 없으면 기록하지 않는다.
   */
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

export interface CommodoreTurnInput {
  /** 기록에 남는 이유 토큰(`code` 또는 `code:N`) — 화면이 로케일로 옮긴다. */
  readonly reasons: readonly string[];
  /** 모델에게 가는 깨움 문장 — 토큰과 같은 순서의 영어 문장. 없으면 토큰 그대로. */
  readonly sentences?: readonly string[];
  /** 이전 세션의 응답도 포함하는 모델 전용 진단. 기록하지 않는다. */
  readonly openUIFeedback?: string;
  /** 깨움 노트 아래에 싣는 보드 요약(모델 입력). */
  readonly board?: string;
  /** wake 줄 바로 뒤에 남는 보드 범위 — 보고 표식 검증에도 쓰지만 목록 자체를 모델에게 보내지 않는다. */
  readonly scope?: Pick<Extract<CommodoreTranscriptEntry, { kind: "wake-scope" }>, "woke">;
  /** 사람 입력이 없어도 루틴·연락 등이 함께 깨웠다면 목표 보고 전용 턴이 아니다. */
  readonly hasNonObjectiveWake?: boolean;
  /** 교대·재시작 세션의 첫 턴 — 최근 행위 요약. 깨움 문장 앞에 선다. */
  readonly replacementSummary?: readonly string[];
  /** 새 세션 첫 턴에만 — 끝나지 않은 하던 일. */
  readonly errands?: readonly CommodoreErrand[];
  /** 사람이 사령관에게 보낸 메시지 — 도구가 없는 유일한 입력이라 깨움 문장 뒤에 그대로 선다. */
  readonly messages?: readonly (string | { readonly text: string; readonly images: readonly Extract<AgentInputBlock, { type: "image" }>[] })[];
  /** 다른 사령관의 말. 사람 입력이나 사람 권한으로 취급하지 않는다. */
  readonly mail?: readonly Extract<CommodoreTranscriptEntry, { kind: "received" }>[];
  /** 다른 사령관이 함께 보낸 이미지 — 사람 메시지 첨부와 같은 ID 공간으로 복사한다. */
  readonly mailImages?: readonly { readonly messageId: string; readonly images: readonly Extract<AgentInputBlock, { type: "image" }>[] }[];
  /**
   * 속한 TaskForce 블록 — 새 원장 항목을 싣고, 새 세션 첫 턴에만 읽은 최근 이력을 보탠다.
   * 1:1 기록·기억·연락은 절대 섞지 않는다(격리). 이력은 새 판단 요청이 아니다.
   */
  readonly taskforce?: readonly string[];
  /** 새 TF 항목의 이미지 — 읽은 이력에는 다시 싣지 않고 1:1 메시지와도 구분한다. 사람 발언은 브리핑 복사용 id를 함께 싣는다. */
  readonly taskforceImages?: readonly { readonly taskforceId: string; readonly seq: number; readonly imageIds?: readonly string[]; readonly images: readonly Extract<AgentInputBlock, { type: "image" }>[] }[];
  /**
   * TF로만 깬 턴 — 모델의 자유 텍스트를 1:1 기록에 남기지 않는다(도구 호출만 남는다).
   * 사람 메시지가 함께 실린 턴은 평소대로 기록한다.
   */
  readonly quietText?: boolean;
  /** 턴 식별자 — 감독자가 부여한다. 생략하면 세션이 부여한다. */
  readonly turnId?: string;
  readonly admiralDelegationId?: string;
  /** 단일 TaskForce 판단·질문 후속 턴이면 그 방의 UUID(질문 ask에 귀속). */
  readonly taskforceId?: string;
  /** 턴 기원(`human` | `wake` | `mixed`). */
  readonly source?: CommodoreTurnSource;
  /** 단일 목표 패널에 귀속된 턴이면 그 목표 id. */
  readonly threadObjectiveId?: string;
}

export interface CommodoreTurnOutcome {
  readonly outcome: "ok" | "error" | "cancelled";
  /** 이 턴에서 대화 요약이 실패했고 그 뒤 성공하지 못했다 — 오류 턴이면 이 세션은 넘친 채로 남는다. */
  readonly compactionFailed?: true;
  readonly usage?: AgentUsage;
  /** 정규화된 실패 코드 — 화면 문구·재시도 판정이 같은 낱말을 본다. */
  readonly error?: string;
  /** 실패 원문을 가려 한 줄로 접은 요약 — 재시도 줄이 페이지 경계를 넘어도 함께 남는다. */
  readonly detail?: string;
  /** 이 턴에서 보드에 쓴 행위 수. */
  readonly actions: number;
}

export interface CommodoreSession {
  readonly coordinates: CommodoreSessionCoordinates;
  /** 이 세션에 묶인 TaskForce·성원 짧은 참조 레지스트리. */
  readonly taskforceRefs?: TaskforceRefRegistry;
  start(): Promise<void>;
  /** 도는 턴에 사람의 말을 건넨다. 도는 턴이 없거나 건넬 수 없으면 false — 부른 쪽이 다음 턴에 싣는다. */
  steer(message: string, id: string, meta?: { readonly threadObjectiveId?: string }): boolean;
  /** 한 턴 — 세션의 턴은 순서대로 돈다. 세션 오류는 결말로 돌아오고 던지지 않는다(폐기된 세션만 던진다). */
  turn(input: CommodoreTurnInput): Promise<CommodoreTurnOutcome>;
  /** 제독 질문은 같은 세션의 단독 턴으로 보내며 1:1 기록과 방송을 만들지 않는다. */
  /** `readOnly`면 그 턴 동안 쓰기 도구를 거절하고 제독에게 보내는 답만 통과시킨다. */
  query(prompt: string, onTool: (name: string, ok: boolean) => void, options?: { readonly readOnly?: boolean }): Promise<void>;
  /** 기본은 턴만 중단한다. 전체 종료 때는 자식도 즉시 닫되 입력 정산은 받는다. */
  cancel(mode?: "close"): void;
  /** 세션이 지금 쓰는 문맥 창의 내역. 턴이 도는 동안이거나 세션이 말하지 못하면 null. */
  contextUsage(): Promise<AgentContextBreakdown | null>;
  /** 자식에 아직 끝나지 않은 백그라운드 작업이 살아 있는가. */
  hasBackgroundTasks(): boolean;
  /** 런타임 세션이 아직 살아 있어 다음 턴을 받을 수 있는가. */
  isAlive(): boolean;
  dispose(): Promise<void>;
}

const MAX_SUMMARY = 200;
/** 한 턴에 남기는 보고 수. 넘으면 앞의 것부터 버린다. */
const MAX_TURN_REPORTS = 20;
const MAX_BOARD_REMARK_SUMMARY = 600;
/** errors.jsonl 한 항목의 상한 — 원인 원문은 남기되 무한히 크지 않게 자른다. */
const MAX_FAILURE_LOG = 8_000;

/** 읽기 동작이거나 제독에게 보내는 답인가. 읽기인지 알 수 없는 도구는 쓰기로 본다. */
function readsOnly(tool: ConsoleMcpTool, args: unknown): boolean {
  const { action, to } = (args ?? {}) as { action?: unknown; to?: unknown };
  if (COMMODORES_TOOL_NAMES.has(tool.name) && action === "message") return to === "admiral";
  return typeof action === "string" && tool.actionSchema?.actions[action]?.kind === "read";
}

export function createCommodoreSession(options: CommodoreSessionOptions): CommodoreSession {
  const now = options.now ?? Date.now;
  // 보드 도구마다 쓰기 action — 호출의 action 이 이 중 하나면 보드 행위로 기록하고 센다. 나머지는 읽기다.
  const boardWrites = new Map(options.boardTools.map((tool) => [tool.name, new Set(Object.entries(tool.actionSchema?.actions ?? {}).flatMap(([action, info]) => (info.kind === "write" ? [action] : [])))]));
  let session: ConsoleResidentSession | null = null;
  let starting: Promise<void> | null = null;
  let disposed = false;
  let ended = false;
  let disposing: Promise<void> | null = null;
  let turnActive = false;
  let runtimeTurnActive = false;
  let runtimeTurnBlocked = false;
  let runtimeTurnId: string | null = null;
  let runtimeTurnOutcome: CommodoreTurnOutcome | null = null;
  let pendingRuntimeStart = false;
  const pendingRuntimeEvents: AgentEvent[] = [];
  interface SavedPrimaryTurn {
    readonly turnActions: number;
    readonly turnResult: CommodoreTurnOutcome | null;
    readonly compactionFailed: boolean;
    readonly textBuffer: string;
    readonly pendingExplicitReport: CommodoreReport | undefined;
    readonly activeTextReport: CommodoreReport | undefined;
    readonly pendingBoardObjectives: CommodoreReportObjective[];
    readonly quietText: boolean;
    readonly turnTextBlocks: string[];
    readonly thinkingBuffer: string;
    readonly toolErrors: Map<string, string>;
    readonly observedBoardResults: ObservedBoardResult[];
    readonly createdCommodores: { readonly callId?: string; readonly commodoreId: string; readonly alias: string }[];
    readonly steeredMeta: Map<string, { readonly threadObjectiveId?: string }>;
    readonly delegationReports: readonly CommodoreDelegationReport[];
    readonly delegationReportTarget: string | undefined;
    readonly reportFilter: ReportLine | undefined;
    readonly currentTurnMeta: CommodoreTranscriptTurnMeta;
    readonly pendingWakeRecord: (() => void) | null;
  }
  let savedPrimaryTurn: SavedPrimaryTurn | null = null;
  let pendingWakeRecord: (() => void) | null = null;
  let backgroundTasksActive = false;
  interface TaskOrigin {
    readonly admiralDelegationId?: string;
    readonly taskforceId?: string;
    readonly quietText: boolean;
    readonly unknown?: true;
    /** 정식 턴 안에서 끝난 작업 — 바로 이어 열린 자동 턴은 그대로 잇고, 다음 정식 턴이 수락되면 묵은 출처로 지운다. */
    readonly endedInTurnId?: string;
  }
  const liveTaskOrigins = new Map<string, TaskOrigin>();
  const pendingTaskOrigins: TaskOrigin[] = [];
  let activeRuntimeOrigin: TaskOrigin | null = null;

  // 텍스트·사고는 델타로 온다 — 블록 단위로 모아 도구 호출·결과 경계에서 기록 한 줄로 내린다.
  // TF로만 깬 턴(quietText)은 자유 텍스트를 1:1 기록에 남기지 않는다. 도구 호출은 그대로 남는다.
  let textBuffer = "";
  let reportFilter: ReportLine | undefined;
  let pendingExplicitReport: CommodoreReport | undefined;
  let activeTextReport: CommodoreReport | undefined;
  // 턴 안에서 실제 성공한 보드 결과(추가·구상·개시·보관) — 다음 응답 글의 보고 목표 줄에 결정론적으로 잇고, 소비하거나 턴이 닫히면 비운다.
  const pendingBoardObjectives: CommodoreReportObjective[] = [];
  let quietText = false;
  const turnTextBlocks: string[] = [];
  let thinkingBuffer = "";
  let queryEvents: ReturnType<typeof createResidentEvents> | null = null;
  let readOnlyQuery = false;
  // 거절 코드 — 세션 이벤트(tool-end)는 결과를 싣지 않으므로, 도구를 감싸 결과의 `error` 한 낱말만 호출 id·이름으로 기억한다.
  const toolErrors = new Map<string, string>();
  // 보드 쓰기 실행 결과 — `add`/`plan`/`commence`/`archive`/`remove` 의 실제 성공·실패와 대상 정보를 호출 id 우선·FIFO 예비로 잇는다.
  const observedBoardResults: ObservedBoardResult[] = [];
  // 생성 결과는 UUID·별칭만 보관한다. 호출 id가 없는 호스트는 같은 별칭의 완료 순서로 연결한다.
  const createdCommodores: { readonly callId?: string; readonly commodoreId: string; readonly alias: string }[] = [];
  let turnActions = 0;
  let turnResult: CommodoreTurnOutcome | null = null;
  let compactionFailed = false;
  /** 이 턴이 제독에게 한 보고. 제독은 마지막 것을 읽고 나머지는 기록에만 남는다. */
  let delegationReports: readonly CommodoreDelegationReport[] = [];
  let delegationReportTarget: string | undefined;
  let currentTurnMeta: CommodoreTranscriptTurnMeta = {};
  const steeredMeta = new Map<string, { readonly threadObjectiveId?: string }>();
  const turnMeta = (): CommodoreTranscriptTurnMeta => ({
    ...(currentTurnMeta.admiralDelegationId ? { admiralDelegationId: currentTurnMeta.admiralDelegationId } : {}),
    ...(currentTurnMeta.taskforceId ? { taskforceId: currentTurnMeta.taskforceId } : {}),
    ...(currentTurnMeta.turnId ? { turnId: currentTurnMeta.turnId } : {}),
    ...(currentTurnMeta.source ? { source: currentTurnMeta.source } : {}),
    ...(currentTurnMeta.threadObjectiveId ? { threadObjectiveId: currentTurnMeta.threadObjectiveId } : {}),
  });
  // 지휘관과 같은 계열 reporter — 도구 이름→계열 표를 복제하지 않고 그대로 쓴다. 턴 경계도 같다.
  const stepReporter: ChatStepReporter | null = options.onStep ? createChatStepReporter(options.onStep) : null;

  const record = (entry: CommodoreTranscriptInput) => {
    try { options.store.transcriptAppend(options.commodoreId, entry); }
    catch (error) { console.warn(`[objectives] commodore transcript append failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  /**
   * 턴 실패 원문을 Console의 로컬 오류 로그에 남긴다 — 화면에는 마스킹한 1줄 요약만 가므로,
   * 사후 디버깅에 필요한 원인·스택은 여기 남아야 한다(민감 토큰·개인 경로는 가린다).
   */
  const logTurnFailure = (kind: string, failure: FailureClassification, raw: string, thrown?: unknown) => {
    const log = options.recordFailure;
    if (!log) return;
    try {
      const where = `commodore ${options.commodoreId} · ${options.coordinates.model}${options.coordinates.effort ? `/${options.coordinates.effort}` : ""}`;
      const logged = new Error(clip(maskSensitiveInfo(`${where} · ${failure.code} · ${raw}`), MAX_FAILURE_LOG));
      // 원래 스택이 있으면 그것을, 없으면 방금 만든 스택을 쓴다 — 둘 다 콘솔 사용자 경로를 담을 수 있어 가린다.
      const stack = thrown instanceof Error ? thrown.stack : logged.stack;
      if (stack) logged.stack = clip(maskSensitiveInfo(stack), MAX_FAILURE_LOG);
      log(kind, logged);
    } catch { /* 진단 기록 실패가 턴 결과를 바꾸지 않는다 */ }
  };
  const commitTextBlock = (meta: CommodoreTranscriptTurnMeta) => {
    const report = activeTextReport;
    if (textBuffer.trim()) {
      turnTextBlocks.push(textBuffer);
      if (!quietText) {
        record({ kind: "text", ...meta, text: clip(textBuffer, MAX_TRANSCRIPT_TEXT), ...(report ? { report } : {}) });
        if (pendingBoardObjectives.length > 0 && report) pendingBoardObjectives.length = 0;
      }
    }
    textBuffer = "";
    activeTextReport = undefined;
    pendingExplicitReport = undefined;
  };
  const appendText = (text: string) => {
    if (!text) return;
    textBuffer += text;
    if (!activeTextReport && !quietText) {
      activeTextReport = resolveTextReport(pendingExplicitReport, pendingBoardObjectives);
    }
    const report = activeTextReport;
    if (!(quietText && runtimeTurnActive)) {
      options.onLive?.({ kind: "text-delta", ...turnMeta(), text, ...(report ? { report } : {}) });
    }
    stepReporter?.observe({ kind: "text-delta", text });
  };
  const consumeReportEvents = (events: readonly ReportMarkerEvent<CommodoreReport>[]) => {
    for (const part of events) {
      if (part.kind === "report") {
        // 선행 본문이 있으면 먼저 확정해 스트리밍·저장·재진입의 블록 경계를 일치시킨다.
        if (textBuffer.trim()) commitTextBlock(turnMeta());
        else { textBuffer = ""; activeTextReport = undefined; }
        pendingExplicitReport = part.report;
      } else {
        appendText(part.text);
      }
    }
  };
  const flushText = (steering = false) => {
    const meta = turnMeta();
    if (reportFilter) consumeReportEvents(reportFilter.finish(steering));
    commitTextBlock(meta);
    if (thinkingBuffer.trim() && !quietText) record({ kind: "thinking", ...meta, text: clip(thinkingBuffer, MAX_TRANSCRIPT_TEXT) });
    thinkingBuffer = "";
  };
  const liveObjectiveTitle = (objectiveId: string): string | undefined => {
    try {
      const title = options.objective?.(objectiveId)?.title.trim();
      if (title) return title.slice(0, 200);
    } catch { /* 조회 실패는 기록이나 도구 실행을 막지 않는다 */ }
    return undefined;
  };
  const upsertPendingBoardObjective = (
    id: string,
    title: string | undefined,
    state: CommodoreReportObjectiveState | undefined,
  ) => {
    upsertReportObjective(
      pendingBoardObjectives,
      { id, ...(title ? { title } : {}), ...(state ? { state } : {}) },
      { max: MAX_SCOPE_ITEMS, create: (item) => item },
    );
  };
  const removePendingBoardObjective = (id: string) => {
    removeReportObjective(pendingBoardObjectives, id);
  };
  const pushObservedBoardResult = (entry: ObservedBoardResult) => {
    if (entry.callId) {
      const existingIndex = observedBoardResults.findIndex((item) => item.callId === entry.callId);
      if (existingIndex >= 0) {
        observedBoardResults[existingIndex] = entry;
        return;
      }
    }
    observedBoardResults.push(entry);
  };
  const takeObservedBoardResult = (toolName: string, action: string | undefined, id: string | undefined, allowQueue: boolean): ObservedBoardResult | undefined => {
    if (id) {
      const byIdIndex = observedBoardResults.findIndex((entry) => entry.callId === id);
      if (byIdIndex >= 0) return observedBoardResults.splice(byIdIndex, 1)[0];
    }
    if (!allowQueue) return undefined;
    const byNameIndex = observedBoardResults.findIndex((entry) =>
      entry.toolName === toolName && (!action || !entry.action || entry.action === action));
    if (byNameIndex >= 0) return observedBoardResults.splice(byNameIndex, 1)[0];
    return undefined;
  };
  const recordTool = (name: string, input: unknown, ok: boolean | undefined, id?: string, eventError?: string) => {
    const isCommodoreServer = !name.startsWith("mcp__") || name.startsWith(`mcp__${FLEET_COMMODORE_TOOL_GROUP}__`);
    const described = describeTool(name, input, boardWrites);
    // 실제 보드 쓰기 실행 결과 — 호출 id 우선, 호출 id가 다를 수 있는 경로(served MCP)는 같은 도구·action 의 FIFO 순으로 잇는다.
    const writes = isCommodoreServer && !COMMODORES_TOOL_NAMES.has(described.name) ? boardWrites.get(described.name) : undefined;
    const isWrite = !!described.action && (writes?.has(described.action) ?? false);
    const missingInput = input === undefined;
    const observedResult = isCommodoreServer && writes
      ? takeObservedBoardResult(described.name, described.action, id, isWrite || missingInput)
      : undefined;
    const effectiveOk = ok === false || observedResult?.ok === false ? false : ok;
    const action = described.action ?? (observedResult?.action && writes?.has(observedResult.action) ? observedResult.action : undefined);
    if (described.counts && effectiveOk !== false) turnActions += 1;
    const error = effectiveOk === false ? (id && toolErrors.get(id)) || (isCommodoreServer ? toolErrors.get(`name:${described.name}`) : undefined) || eventError : undefined;
    const resultInfo = effectiveOk !== false ? observedResult?.info : undefined;
    if (id) toolErrors.delete(id);
    if (isCommodoreServer) toolErrors.delete(`name:${described.name}`);
    const isArchiveAction = action === "archive" || action === "remove";
    const isRestoreAction = action === "restore";
    const archived = isArchiveAction && resultInfo?.archived?.length ? resultInfo.archived : undefined;
    const restored = isRestoreAction && resultInfo?.restored?.length ? resultInfo.restored : undefined;
    const deletedCount = isArchiveAction && resultInfo?.deletedCount ? resultInfo.deletedCount : undefined;
    if (!quietText && effectiveOk !== false && resultInfo) {
      if (isArchiveAction) {
        if (resultInfo.deletedIds?.length) {
          for (const deletedId of resultInfo.deletedIds) removePendingBoardObjective(deletedId);
        }
        if (archived) {
          for (const target of archived) upsertPendingBoardObjective(target.id, target.title, "archive");
        }
      } else if (isRestoreAction && restored) {
        for (const target of restored) upsertPendingBoardObjective(target.id, target.title, "restore");
      } else if (resultInfo.confirmedOk) {
        const mappedState = reportObjectiveStateForAction(action);
        if (mappedState) {
          const targetId = resultInfo.objectiveId ?? described.objectiveId;
          if (action === "merge" && resultInfo.mergedIds?.length) {
            for (const mergedId of resultInfo.mergedIds) {
              if (mergedId !== targetId) removePendingBoardObjective(mergedId);
            }
          }
          const targetTitle = resultInfo.title ?? (targetId ? liveObjectiveTitle(targetId) : undefined) ?? described.title;
          if (targetId) upsertPendingBoardObjective(targetId, targetTitle, mappedState);
        }
      }
    }
    const objectiveId = described.objectiveId ?? resultInfo?.objectiveId;
    const title = described.title ?? resultInfo?.title;
    const args = input as { action?: unknown; alias?: unknown } | undefined;
    const createdIndex = isCommodoreServer && COMMODORES_TOOL_NAMES.has(described.name) && args?.action === "create"
      ? createdCommodores.findIndex((created) => created.callId ? created.callId === id : created.alias === args.alias) : -1;
    const created = createdIndex >= 0 ? createdCommodores.splice(createdIndex, 1)[0] : undefined;
    record({ kind: "tool", ...turnMeta(), name: described.name, ...(described.summary ? { summary: described.summary } : {}), ...(effectiveOk === undefined ? {} : { ok: effectiveOk }), ...(action ? { action } : {}), ...(objectiveId ? { objectiveId } : {}), ...(title ? { title } : {}), ...(archived ? { archived } : {}), ...(restored ? { restored } : {}), ...(deletedCount ? { deletedCount } : {}), ...(created && effectiveOk !== false ? { action: "create", commodoreId: created.commodoreId, alias: created.alias } : {}), ...(error ? { error } : {}) });
  };
  /** 거절 코드와 생성한 사령관의 공개 좌표·실제 보드 처리 결과를 기억한다 — 결과 자체는 그대로 돌려준다. */
  const observed = (tool: ConsoleMcpTool): ConsoleMcpTool => ({
    ...tool,
    execute: async (args, context) => {
      if (queryEvents) return readOnlyQuery && !readsOnly(tool, args) ? { isError: true, content: [{ type: "text" as const, text: "read_only_turn" }], structuredContent: { error: "read_only_turn" } } : tool.execute(args, context);
      ensureWakeRecorded();
      const beforeTitles = new Map<string, string>();
      const callObj = args && typeof args === "object" && !Array.isArray(args)
        ? args as { action?: unknown; objectiveId?: unknown; objectiveIds?: unknown; into?: unknown; from?: unknown; title?: unknown }
        : undefined;
      const callAction = typeof callObj?.action === "string" ? callObj.action : undefined;
      const isBoardTool = boardWrites.has(tool.name) && !COMMODORES_TOOL_NAMES.has(tool.name);
      const isBoardWrite = isBoardTool && !!callAction && (boardWrites.get(tool.name)?.has(callAction) ?? false);
      const isArchiveCall = isBoardWrite && (callAction === "archive" || callAction === "remove");
      const isRestoreCall = isBoardWrite && callAction === "restore";
      const isMergeCall = isBoardWrite && callAction === "merge";
      if ((isArchiveCall || isRestoreCall) && Array.isArray(callObj?.objectiveIds)) {
        for (const rawId of callObj.objectiveIds) {
          if (typeof rawId !== "string" || rawId.length === 0 || rawId.length > 128) continue;
          const title = liveObjectiveTitle(rawId);
          if (title) beforeTitles.set(rawId, title);
        }
      } else if (isMergeCall) {
        if (typeof callObj?.into === "string" && callObj.into.length > 0 && callObj.into.length <= 128) {
          const title = liveObjectiveTitle(callObj.into);
          if (title) beforeTitles.set(callObj.into, title);
        }
      }
      let result: Awaited<ReturnType<ConsoleMcpTool["execute"]>>;
      try {
        result = await tool.execute(args, context);
      } catch (error) {
        if (turnActive && isBoardWrite) {
          pushObservedBoardResult({ ...(context.toolCallId ? { callId: context.toolCallId } : {}), toolName: tool.name, ...(callAction ? { action: callAction } : {}), ok: false });
        }
        throw error;
      }
      const code = errorCodeOf(result);
      const isErrorResult = (result as { isError?: boolean } | null)?.isError === true;
      const rawInfo = isBoardTool ? resultObjectiveOf(result) : {};
      const explicitOkFalse = rawInfo.ok === false;
      if (code || isErrorResult || explicitOkFalse) {
        if (code) { if (context.toolCallId) toolErrors.set(context.toolCallId, code); toolErrors.set(`name:${tool.name}`, code); }
        if (turnActive && isBoardWrite) {
          pushObservedBoardResult({ ...(context.toolCallId ? { callId: context.toolCallId } : {}), toolName: tool.name, ...(callAction ? { action: callAction } : {}), ok: false });
        }
      } else {
        if (context.toolCallId) toolErrors.delete(context.toolCallId);
        toolErrors.delete(`name:${tool.name}`);
      }
      if (!code && !isErrorResult && !explicitOkFalse && isBoardWrite) {
        // 실제 보드 쓰기 결과를 기록 한 줄과 후속 응답 상단 관련목표 줄에 잇는다.
        const resolveTitle = (objectiveId: string): string | undefined => liveObjectiveTitle(objectiveId) ?? beforeTitles.get(objectiveId);
        const rawCallObjectiveId = typeof callObj?.objectiveId === "string" && callObj.objectiveId.length >= 1 && callObj.objectiveId.length <= 128
          ? callObj.objectiveId
          : isMergeCall && typeof callObj?.into === "string" && callObj.into.length >= 1 && callObj.into.length <= 128
            ? callObj.into
            : undefined;
        const callTitle = typeof callObj?.title === "string" ? callObj.title.trim().slice(0, 200) || undefined : undefined;
        let archived: { readonly id: string; readonly title: string }[] | undefined;
        let restored: { readonly id: string; readonly title: string }[] | undefined;
        let deletedIds: readonly string[] | undefined;
        let deletedCount: number | undefined;
        let objectiveId = rawInfo.objectiveId
          ?? (!isArchiveCall && !isRestoreCall && reportObjectiveStateForAction(callAction) !== undefined ? rawCallObjectiveId : undefined);
        let title = callAction === "add"
          ? (rawInfo.title ?? (objectiveId ? resolveTitle(objectiveId) : undefined) ?? callTitle)
          : ((objectiveId ? resolveTitle(objectiveId) : undefined) ?? rawInfo.title ?? callTitle);
        if (isArchiveCall) {
          const archivedIds = rawInfo.archivedIds ?? [];
          const removedDeletedIds = rawInfo.deletedIds ?? [];
          if (archivedIds.length > 0) {
            const resolved = archivedIds.flatMap((id) => {
              const label = resolveTitle(id);
              return label ? [{ id, title: label }] : [];
            });
            if (resolved.length === archivedIds.length) archived = resolved;
          }
          if (removedDeletedIds.length > 0) {
            deletedIds = removedDeletedIds;
            deletedCount = removedDeletedIds.length;
            if (removedDeletedIds.length === 1) {
              objectiveId = removedDeletedIds[0];
              title = beforeTitles.get(removedDeletedIds[0]!) ?? resolveTitle(removedDeletedIds[0]!);
            }
          } else if (archived?.length === 1) {
            objectiveId = archived[0]!.id;
            title = archived[0]!.title;
          }
        } else if (isRestoreCall) {
          const restoredIds = rawInfo.restoredIds ?? [];
          if (restoredIds.length > 0) {
            const resolved = restoredIds.flatMap((id) => {
              const label = resolveTitle(id);
              return label ? [{ id, title: label }] : [];
            });
            if (resolved.length === restoredIds.length) restored = resolved;
          }
          if (restored?.length === 1) {
            objectiveId = restored[0]!.id;
            title = restored[0]!.title;
          }
        }
        const info: ResolvedToolResultInfo = {
          ...(objectiveId ? { objectiveId } : {}),
          ...(title ? { title } : {}),
          ...(archived?.length ? { archived } : {}),
          ...(restored?.length ? { restored } : {}),
          ...(deletedIds?.length ? { deletedIds } : {}),
          ...(deletedCount ? { deletedCount } : {}),
          ...(rawInfo.mergedIds?.length ? { mergedIds: rawInfo.mergedIds } : {}),
          ...(rawInfo.ok === true ? { confirmedOk: true as const } : {}),
        };
        if (turnActive) {
          pushObservedBoardResult({
            ...(context.toolCallId ? { callId: context.toolCallId } : {}),
            toolName: tool.name,
            ...(callAction ? { action: callAction } : {}),
            ok: true,
            info,
          });
        }
      }
      if (COMMODORES_TOOL_NAMES.has(tool.name)) {
        const call = args as { action?: unknown; alias?: unknown };
        const reply = result as { isError?: boolean; structuredContent?: { commodoreId?: unknown } };
        const commodoreId = reply.structuredContent?.commodoreId;
        if (call.action === "create" && !reply.isError && !code && typeof commodoreId === "string" && commodoreId.length > 0 && commodoreId.length <= 128 && typeof call.alias === "string" && call.alias.length <= 200) {
          createdCommodores.push({ callId: context.toolCallId, commodoreId, alias: call.alias });
        }
      }
      return result;
    },
  });
  const events = createResidentEvents({
    flush: flushText,
    steps: stepReporter,
    onUnfinishedTool: (start) => recordTool(start.name, start.input, undefined, start.id || undefined),
    onToolStart: (_, name) => options.onLive?.({ kind: "tool-start", ...turnMeta(), name }),
    onToolEnd: (event, _, start) => recordTool(start?.name ?? event.name ?? "tool", start?.input, !event.isError, event.id, event.error),
    onFailure(event) {
      const raw = event.detail ?? "";
      const failure = classifyFailure(raw);
      logTurnFailure("commodore_turn_error", failure, raw || `result:${event.source}`);
      return failure;
    },
    onResult(event, failure, totals) {
      const outcome = event.isError ? "error" : "ok";
      const error = failure ? { error: failure.code, ...(failure.detail ? { detail: failure.detail } : {}) } : {};
      const result: CommodoreTurnOutcome = { outcome, ...(event.usage ? { usage: event.usage } : {}), ...error, ...(compactionFailed ? { compactionFailed: true as const } : {}), actions: turnActions };
      turnResult = result;
      if (runtimeTurnActive) {
        turnActive = false;
        runtimeTurnOutcome = result;
      }
      const reports = !event.isError && delegationReportTarget === currentTurnMeta.admiralDelegationId ? delegationReports : [];
      for (const { summary } of reports.slice(0, -1)) record({ kind: "delegation-progress", admiralDelegationId: currentTurnMeta.admiralDelegationId!, summary });
      const report = reports.at(-1);
      record({ kind: "result", ...turnMeta(), outcome, ...(report ? { delegationReport: report } : {}), ...totals, ...error });
    },
    onCancelled() {
      if (!turnResult) {
        const result: CommodoreTurnOutcome = { outcome: "cancelled", actions: turnActions };
        turnResult = result;
        if (runtimeTurnActive) {
          turnActive = false;
          runtimeTurnOutcome = result;
        }
        record({ kind: "result", ...turnMeta(), outcome: "cancelled" });
      }
    },
  });
  const ensureWakeRecorded = () => {
    const write = pendingWakeRecord;
    if (!write) return;
    pendingWakeRecord = null;
    write();
  };
  const resetTurnState = (quiet: boolean, reportLine: ReportLine) => {
    turnActions = 0; turnResult = null; compactionFailed = false; textBuffer = ""; pendingExplicitReport = undefined; activeTextReport = undefined; pendingBoardObjectives.length = 0; quietText = quiet; turnTextBlocks.length = 0; thinkingBuffer = ""; events.reset(); toolErrors.clear(); observedBoardResults.length = 0; createdCommodores.length = 0; steeredMeta.clear(); delegationReports = []; delegationReportTarget = undefined; reportFilter = reportLine;
  };
  const conflictsRuntimeOrigin = (active: TaskOrigin, next: TaskOrigin): boolean => {
    if (active.unknown || next.unknown) return true;
    if (active.admiralDelegationId !== next.admiralDelegationId) return true;
    if (active.taskforceId !== next.taskforceId) return true;
    return false;
  };
  const pruneStaleTaskOrigins = (admittedTurnId: string | undefined) => {
    for (let i = pendingTaskOrigins.length - 1; i >= 0; i -= 1) {
      const origin = pendingTaskOrigins[i]!;
      if (origin.endedInTurnId !== undefined && origin.endedInTurnId !== admittedTurnId) {
        pendingTaskOrigins.splice(i, 1);
      }
    }
  };
  const savePrimaryTurn = (): SavedPrimaryTurn => ({
    turnActions,
    turnResult,
    compactionFailed,
    textBuffer,
    pendingExplicitReport,
    activeTextReport,
    pendingBoardObjectives: [...pendingBoardObjectives],
    quietText,
    turnTextBlocks: [...turnTextBlocks],
    thinkingBuffer,
    toolErrors: new Map(toolErrors),
    observedBoardResults: [...observedBoardResults],
    createdCommodores: [...createdCommodores],
    steeredMeta: new Map(steeredMeta),
    delegationReports,
    delegationReportTarget,
    reportFilter,
    currentTurnMeta,
    pendingWakeRecord,
  });
  const restorePrimaryTurn = (saved: SavedPrimaryTurn) => {
    turnActions = saved.turnActions;
    turnResult = saved.turnResult;
    compactionFailed = saved.compactionFailed;
    textBuffer = saved.textBuffer;
    pendingExplicitReport = saved.pendingExplicitReport;
    activeTextReport = saved.activeTextReport;
    pendingBoardObjectives.splice(0, pendingBoardObjectives.length, ...saved.pendingBoardObjectives);
    quietText = saved.quietText;
    turnTextBlocks.splice(0, turnTextBlocks.length, ...saved.turnTextBlocks);
    thinkingBuffer = saved.thinkingBuffer;
    toolErrors.clear();
    for (const [k, v] of saved.toolErrors) toolErrors.set(k, v);
    observedBoardResults.splice(0, observedBoardResults.length, ...saved.observedBoardResults);
    createdCommodores.splice(0, createdCommodores.length, ...saved.createdCommodores);
    steeredMeta.clear();
    for (const [k, v] of saved.steeredMeta) steeredMeta.set(k, v);
    delegationReports = saved.delegationReports;
    delegationReportTarget = saved.delegationReportTarget;
    reportFilter = saved.reportFilter;
    currentTurnMeta = saved.currentTurnMeta;
    pendingWakeRecord = saved.pendingWakeRecord;
    turnActive = true;
  };
  const startRuntimeTurn = () => {
    if (runtimeTurnActive || queryEvents) return;
    let preemptingPrimary = false;
    if (turnActive) {
      if (turnResult !== null) {
        pendingRuntimeStart = true;
        return;
      }
      // queued 상태로 잠시 선 주 턴이 있다 — 주 턴 문맥을 보관하고 자동 턴을 자기 출처로 정식 개시한다.
      savedPrimaryTurn = savePrimaryTurn();
      pendingWakeRecord = null;
      preemptingPrimary = true;
    }
    const claimed = pendingTaskOrigins.splice(0);
    const allKnown = claimed.length > 0 && claimed.every((origin) => !origin.unknown);
    const delegationIds = new Set(claimed.map((origin) => origin.admiralDelegationId));
    const unambiguousDelegation = allKnown && claimed.every((origin) => !!origin.admiralDelegationId && !origin.quietText) && delegationIds.size === 1
      ? claimed[0]!.admiralDelegationId
      : undefined;
    const recalledOrigin = claimed.some((origin) => !!origin.admiralDelegationId && options.isDelegationRecalled?.(origin.admiralDelegationId) === true);
    const taskforceIds = new Set(claimed.map((origin) => origin.taskforceId));
    const unambiguousTaskforce = allKnown && claimed.every((origin) => !!origin.taskforceId) && taskforceIds.size === 1
      ? claimed[0]!.taskforceId
      : undefined;
    const runtimeQuiet = !unambiguousDelegation && claimed.some((origin) => origin.quietText || !!origin.admiralDelegationId);
    const turnId = `t_${randomUUID()}`;
    runtimeTurnId = turnId;
    runtimeTurnOutcome = null;
    activeRuntimeOrigin = {
      ...(unambiguousDelegation ? { admiralDelegationId: unambiguousDelegation } : {}),
      ...(unambiguousTaskforce ? { taskforceId: unambiguousTaskforce } : {}),
      quietText: runtimeQuiet,
      ...(!allKnown ? { unknown: true as const } : {}),
    };
    const decision = options.onRuntimeTurn?.({
      phase: "started",
      turnId,
      ...(unambiguousDelegation ? { admiralDelegationId: unambiguousDelegation } : {}),
      ...(recalledOrigin ? { recalled: true as const } : {}),
      ...(preemptingPrimary ? { preemptingPrimary: true as const } : {}),
      source: "wake",
    });
    if (decision?.blocked) {
      runtimeTurnActive = true;
      runtimeTurnBlocked = true;
      turnActive = false;
      currentTurnMeta = {};
      delegationReports = [];
      delegationReportTarget = undefined;
      session?.cancel();
      for (const buffered of pendingRuntimeEvents.splice(0)) onEvent(buffered);
      return;
    }
    resetTurnState(runtimeQuiet, new ReportLine(new Set(), options.objective));
    currentTurnMeta = {
      ...(unambiguousDelegation ? { admiralDelegationId: unambiguousDelegation } : {}),
      ...(unambiguousTaskforce ? { taskforceId: unambiguousTaskforce } : {}),
      turnId,
      source: "wake",
    };
    turnActive = true;
    runtimeTurnActive = true;
    runtimeTurnBlocked = false;
    stepReporter?.turnOpened();
    record({ kind: "wake", ...turnMeta(), reasons: ["background-task"] });
    for (const buffered of pendingRuntimeEvents.splice(0)) onEvent(buffered);
  };
  const finishRuntimeTurn = () => {
    if (!runtimeTurnActive) return;
    const turnId = runtimeTurnId ?? `t_${randomUUID()}`;
    const blocked = runtimeTurnBlocked;
    const saved = savedPrimaryTurn;
    savedPrimaryTurn = null;
    const resumingPrimary = saved !== null;
    const outcome = runtimeTurnOutcome ?? turnResult ?? (blocked ? { outcome: "cancelled" as const, actions: 0 } : { outcome: "error" as const, error: "no_result", actions: turnActions });
    runtimeTurnActive = false;
    runtimeTurnBlocked = false;
    runtimeTurnId = null;
    runtimeTurnOutcome = null;
    activeRuntimeOrigin = null;
    turnActive = false;
    if (!blocked) {
      if (!turnResult && reportFilter) flushText();
      pendingBoardObjectives.length = 0;
      observedBoardResults.length = 0;
      reportFilter = undefined;
      stepReporter?.turnClosed();
      addRunTotals(outcome.usage?.costUsd, outcome.actions);
    }
    currentTurnMeta = {};
    steeredMeta.clear();
    delegationReports = [];
    delegationReportTarget = undefined;
    if (saved) restorePrimaryTurn(saved);
    options.onRuntimeTurn?.({ phase: "ended", turnId, outcome, ...(blocked ? { blocked: true as const } : {}), ...(resumingPrimary ? { resumingPrimary: true as const } : {}) });
  };
  const onEvent = (event: AgentEvent) => {
    if (disposed) return;
    if (queryEvents && event.kind !== "background-tasks" && event.kind !== "session-ended" && event.kind !== "task" && event.kind !== "turn-started" && event.kind !== "turn-ended") {
      queryEvents.observe(event);
      return;
    }
    if (pendingRuntimeStart && event.kind !== "background-tasks" && event.kind !== "session-ended" && event.kind !== "task" && event.kind !== "turn-started") {
      pendingRuntimeEvents.push(event);
      return;
    }
    if (event.kind !== "background-tasks" && event.kind !== "session-ended" && event.kind !== "task" && event.kind !== "turn-started" && event.kind !== "turn-ended") {
      ensureWakeRecorded();
    }
    switch (event.kind) {
      case "task":
        if (event.phase === "started") {
          const origin: TaskOrigin = turnActive && !runtimeTurnBlocked
            ? {
                ...(currentTurnMeta.admiralDelegationId ? { admiralDelegationId: currentTurnMeta.admiralDelegationId } : {}),
                ...(currentTurnMeta.taskforceId ? { taskforceId: currentTurnMeta.taskforceId } : {}),
                quietText,
                ...(runtimeTurnActive && activeRuntimeOrigin?.unknown ? { unknown: true as const } : {}),
              }
            : { quietText: false, unknown: true };
          liveTaskOrigins.set(event.taskId, origin);
        } else {
          const origin = liveTaskOrigins.get(event.taskId);
          if (origin) {
            liveTaskOrigins.delete(event.taskId);
            if (runtimeTurnActive && activeRuntimeOrigin) {
              if (origin.admiralDelegationId && options.isDelegationRecalled?.(origin.admiralDelegationId) === true && !runtimeTurnBlocked) {
                if (currentTurnMeta.admiralDelegationId) {
                  const { admiralDelegationId: _drop, ...rest } = currentTurnMeta;
                  currentTurnMeta = rest;
                }
                runtimeTurnBlocked = true;
                turnActive = false;
                delegationReports = [];
                delegationReportTarget = undefined;
                session?.cancel();
              } else if (conflictsRuntimeOrigin(activeRuntimeOrigin, origin)) {
                if (currentTurnMeta.admiralDelegationId) {
                  const { admiralDelegationId: _drop, ...rest } = currentTurnMeta;
                  currentTurnMeta = rest;
                }
                activeRuntimeOrigin = {
                  ...(activeRuntimeOrigin.taskforceId === origin.taskforceId && activeRuntimeOrigin.taskforceId ? { taskforceId: activeRuntimeOrigin.taskforceId } : {}),
                  quietText: activeRuntimeOrigin.quietText || origin.quietText || !!activeRuntimeOrigin.admiralDelegationId || !!origin.admiralDelegationId,
                  unknown: true,
                };
                if (activeRuntimeOrigin.quietText) quietText = true;
              }
            } else {
              pendingTaskOrigins.push(
                turnActive && currentTurnMeta.turnId
                  ? { ...origin, endedInTurnId: currentTurnMeta.turnId }
                  : origin,
              );
            }
          }
        }
        return;
      case "turn-started":
        if (event.by === "runtime") startRuntimeTurn();
        return;
      case "turn-ended":
        finishRuntimeTurn();
        return;
      case "text":
        if (runtimeTurnBlocked) return;
        if (turnActive && !turnResult) {
          if (reportFilter) consumeReportEvents(reportFilter.push(event.text));
          else appendText(event.text);
        }
        return;
      case "thinking":
        if (runtimeTurnBlocked || !turnActive) return;
        thinkingBuffer += event.text;
        return;
      case "compact-failed": compactionFailed = true; return;
      case "input-started": {
        if (runtimeTurnBlocked) return;
        // 중도 steer 직전까지 쌓인 텍스트는 기존 턴 귀속으로 먼저 확정하고, 이후 출력부터 혼합·메인 귀속으로 전환한다.
        flushText(true);
        const meta = steeredMeta.get(event.id);
        steeredMeta.delete(event.id);
        if (currentTurnMeta.turnId) {
          const nextSource: CommodoreTurnSource = currentTurnMeta.source === "wake" ? "mixed" : (currentTurnMeta.source ?? "human");
          const nextThreadObjectiveId = currentTurnMeta.threadObjectiveId && meta?.threadObjectiveId && currentTurnMeta.threadObjectiveId === meta.threadObjectiveId
            ? currentTurnMeta.threadObjectiveId
            : undefined;
          currentTurnMeta = {
            turnId: currentTurnMeta.turnId,
            source: nextSource,
            ...(nextThreadObjectiveId ? { threadObjectiveId: nextThreadObjectiveId } : {}),
          };
        }
        options.onInput?.({ id: event.id, state: "started" });
        return;
      }
      case "input-cancelled":
        steeredMeta.delete(event.id);
        options.onInput?.({ id: event.id, state: "cancelled" });
        return;
      case "background-tasks":
        if (backgroundTasksActive !== event.active) {
          backgroundTasksActive = event.active;
          options.onBackgroundTasks?.(backgroundTasksActive);
        }
        return;
      case "compacted":
        compactionFailed = false;
        flushText();
        stepReporter?.observe({ kind: "command-progress", phase: "compacting" });
        record({ kind: "compacted", trigger: event.trigger, preTokens: Math.round(event.preTokens), ...(event.postTokens !== undefined ? { postTokens: Math.round(event.postTokens) } : {}) });
        return;
      case "session-ended":
        liveTaskOrigins.clear();
        pendingTaskOrigins.length = 0;
        pendingRuntimeStart = false;
        pendingRuntimeEvents.length = 0;
        if (runtimeTurnActive) finishRuntimeTurn();
        if (!ended) {
          ended = true;
          options.onSessionEnded?.();
        }
        return;
      default:
        if (runtimeTurnBlocked) return;
        events.observe(event);
    }
  };

  /** 턴마다 싣는 기억 인덱스 — 대화가 접혀도(compaction) 사령관이 무엇을 기억하는지 다시 본다. 읽지 못하면 비운 채로 간다. */
  const readMemoryIndex = (): string => {
    try { return options.store.memory.index(options.commodoreId); }
    catch (error) { console.warn(`[objectives] commodore memory index unreadable: ${error instanceof Error ? error.message : String(error)}`); return ""; }
  };

  const theaterNote = () => `Current added Theaters: ${JSON.stringify(options.theaters?.().map(({ theaterId, label, root }) => ({ theaterId, label, ...(root ? { root } : { available: false }) })) ?? [])}`;

  const open = async () => {
    // 세션을 여는 순간의 Theater 들 — 추가 폴더로 주어 파일을 읽게 한다. 그 프로젝트 스킬은 싣지 않는다. 뒤에 더한 Theater 는 다음 세션부터 폴더로 붙는다.
    // Theater 의 `.mcp.json` 서버는 싣지 않는다 — Theater 에서 하는 실무는 그 목표의 지휘관·구성원 몫이다.
    const roots = [...new Set((options.theaters?.() ?? []).flatMap(({ root }) => (root ? [root] : [])))];
    const tools = createCommodoreTools({ commodoreId: options.commodoreId, theaterRoot: options.theaterRoot, cwd: options.cwd, store: options.store, now, onDelegationReport: (report) => {
      const activeDelegation = turnActive && !turnResult && !runtimeTurnBlocked ? currentTurnMeta.admiralDelegationId : undefined;
      if (!activeDelegation) return;
      // 같은 보고를 되풀이하면 마지막 하나만 둔다.
      const earlier = delegationReportTarget === activeDelegation ? delegationReports : [];
      delegationReports = [...(earlier.at(-1)?.summary === report.summary ? earlier.slice(0, -1) : earlier), report].slice(-MAX_TURN_REPORTS);
      delegationReportTarget = activeDelegation;
    }, turnMeta: () => {
      if (!turnActive || runtimeTurnBlocked || turnResult) return undefined;
      ensureWakeRecorded();
      return turnMeta();
    }, ...(options.taskforce ? { taskforce: options.taskforce } : {}), ...(options.taskforceRefs ? { taskforceRefs: options.taskforceRefs } : {}), ...(options.objective ? { objective: options.objective } : {}), ...(options.proposals ? { proposals: options.proposals } : {}), ...(options.requestMemoryConsolidation ? { requestMemoryConsolidation: options.requestMemoryConsolidation } : {}) });
    const state = options.store.read(options.commodoreId);
    const runtime = catalogModelRuntime(options.coordinates.model);
    const created = await options.agent.createSession({
      model: options.coordinates.model,
      ...(options.coordinates.speed ? { modelSpeed: options.coordinates.speed } : {}),
      // 라벨과 UUID 앞부분으로 세션 이름을 만든다. provider 세션 id와는 별개다.
      sessionName: `commodore-${(state?.alias ?? "commodore").normalize("NFKC").replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 20) || "theater"}-${options.commodoreId.slice(0, 12)}`,
      callerSessionId: `commodore:${options.commodoreId}`,
      ...(options.coordinates.effort ? { effort: options.coordinates.effort } : {}),
      systemPrompt: commodoreSystemPrompt(
        options.theaterLabel,
        options.language,
        { commodoreId: options.commodoreId, alias: state?.alias, ...(options.voice ? { voice: options.voice } : {}), ...(state?.description.text ? { description: state.description.text } : {}) },
        runtime === "codex" ? { runtime } : undefined,
      ),
      // 사령관은 fleet-memory를 쓴다. SDK 자동 메모리는 지휘관 설정과 무관하게 항상 끈다.
      autoMemoryEnabled: false,
      settlement: "result",
      cwd: options.cwd,
      saveReadImage: (image) => {
        if (!turnActive || disposed || !options.store.images.save(options.commodoreId, image.id, [image])) return;
        flushText();
        record({ kind: "read-media", ...turnMeta(), id: image.id, ...(image.recording ? { recording: true } : {}) });
      },
      ...(options.coordinates.compactAt ? { compactAt: options.coordinates.compactAt } : {}),
      workspace: { ...residentPluginWorkspace(options.plugins?.() ?? []), additionalDirectories: roots },
      tools: {
        // 검색 가능 여부와 미지원 시 전체 로딩은 Claude가 판단한다. 항상 싣는 보드 도구는 아래에서 지정한다.
        builtins: ["WebSearch", "WebFetch", "Read", "Edit", "Write", "Bash", "Glob", "Grep", "Skill", ...(runtime === "claude" ? ["ToolSearch" as const] : [])],
        ...(options.agent.browserTools ? { browser: { scopeId: `commodore:${options.commodoreId}` } } : {}),
        // 컴퓨터 사용은 사령관의 기본 승인이다 — 허용 카드도 사령관별 허용 칸도 없다. 켜고 끄는 것은 사람의 전체 실험 스위치 하나이고,
        // 호스트가 호출마다 그 스위치를 묻는다. 스위치가 꺼진 채 열린 세션도 도구를 받아(resident), 사람이 켜면 곧바로 쓴다.
        computerUse: { enabled: () => true, resident: true, commodoreId: options.commodoreId },
        consoleUse: { commodoreId: options.commodoreId },
        custom: [
          { name: FLEET_COMMODORE_TOOL_GROUP, tools: [...tools.map(observed), ...options.boardTools.map(observed)], alwaysLoad: true },
          ...(options.modelTools ? [{ ...options.modelTools, tools: options.modelTools.tools.map(observed) }] : []),
        ],
      },
      onEvent,
    });
    if (disposed) { await created.dispose(); return; }
    session = created;
  };

  const addRunTotals = (costUsd?: number, actions?: number) => {
    try { options.store.addRunTotals(options.commodoreId, { ...(costUsd ? { costUsd } : {}), ...(actions ? { actions } : {}) }); }
    catch (error) { console.warn(`[objectives] commodore totals failed: ${error instanceof Error ? error.message : String(error)}`); }
  };

  return {
    coordinates: options.coordinates,
    ...(options.taskforceRefs ? { taskforceRefs: options.taskforceRefs } : {}),
    steer(message, id, meta) {
      if (disposed || !turnActive || runtimeTurnActive || currentTurnMeta.admiralDelegationId || !session?.steer) return false;
      // 깨움 턴의 메시지와 같은 머리로 건넨다 — 모델에게는 「사람의 말」 한 덩이로 읽힌다.
      const accepted = session.steer(messageNote([message]), id);
      if (accepted) steeredMeta.set(id, meta ?? {});
      return accepted;
    },
    start() {
      if (disposed) return Promise.reject(new Error("session_disposed"));
      return starting ??= open();
    },
    async contextUsage() {
      if (disposed || turnActive || queryEvents || !session?.contextUsage) return null;
      try { return await session.contextUsage(); } catch { return null; }
    },
    hasBackgroundTasks() {
      return !disposed && backgroundTasksActive;
    },
    isAlive() {
      return !disposed && !ended;
    },
    async turn(input) {
      if (disposed) throw new Error("session_disposed");
      if (runtimeTurnActive) return { outcome: "error", error: "runtime_turn_active", actions: 0 };
      if (!session) await this.start();
      if (!session) throw new Error("session_disposed");
      if (runtimeTurnActive) return { outcome: "error", error: "runtime_turn_active", actions: 0 };
      // 결말은 턴마다 하나 — 전 턴의 잔재가 이번 결말이 되지 않게 비운다.
      const inferredSource: CommodoreTurnSource = input.source ?? inferTurnSource(input);
      const canLinkReport = !input.admiralDelegationId && inferredSource === "wake" && !input.hasNonObjectiveWake && !input.quietText && !!input.scope?.woke.length;
      resetTurnState(!!input.quietText, new ReportLine(
        canLinkReport ? new Set(input.scope!.woke.map((item) => item.id)) : new Set(),
        options.objective,
      ));
      const turnId = input.turnId ?? `t_${randomUUID()}`;
      const initialThreadObjectiveId = input.threadObjectiveId ?? (
        input.source === undefined && inferredSource === "wake" && input.scope && input.scope.woke.length === 1 && input.scope.woke.length <= MAX_SCOPE_ITEMS
          ? input.scope.woke[0]!.id
          : undefined
      );
      currentTurnMeta = {
        ...(input.admiralDelegationId ? { admiralDelegationId: input.admiralDelegationId } : {}),
        ...(input.taskforceId ? { taskforceId: input.taskforceId } : {}),
        turnId,
        source: inferredSource,
        ...(initialThreadObjectiveId ? { threadObjectiveId: initialThreadObjectiveId } : {}),
      };
      const openingMeta = turnMeta();
      pendingWakeRecord = () => {
        record({ kind: "wake", ...openingMeta, reasons: input.reasons });
        if (input.scope) {
          // 상한을 넘으면 앞부분만 싣고 나머지는 수로 — 줄 하나가 스키마에 걸려 통째로 빠지지 않게.
          const { woke } = input.scope;
          record({ kind: "wake-scope", ...openingMeta, woke: woke.slice(0, MAX_SCOPE_ITEMS),
            ...(woke.length > MAX_SCOPE_ITEMS ? { wokeMore: woke.length - MAX_SCOPE_ITEMS } : {}) });
        }
      };
      const mailById = new Map((input.mailImages ?? []).map(({ messageId, images }) => [messageId, images] as const));
      const mailLines = (input.mail ?? []).map((entry) => {
        const base = JSON.stringify({ messageId: entry.messageId, from: entry.from, text: entry.text, ...(entry.replyTo ? { replyTo: entry.replyTo } : {}) });
        const ids = entry.attachments?.map((attachment) => attachment.id) ?? [];
        if (!ids.length) return base;
        return `${base}\nAttached mail images (copy with attachmentIds before the turn ends; do not reconstruct them as text):\n${ids.map((id, index) => `${index + 1}. ${id}`).join("\n")}`;
      });
      const note = [
        ...(input.replacementSummary ? [replacementNote(input.replacementSummary)] : []),
        ...(input.errands?.length ? [errandNote(input.errands)] : []),
        wakeNote(new Date(now()), [...(input.admiralDelegationId ? [ADMIRAL_DELEGATION_MARK] : input.quietText ? [QUIET_TURN_MARK] : []), ...(input.sentences ?? input.reasons)]),
        ...(input.openUIFeedback ? [input.openUIFeedback] : []),
        ...(input.board ? [input.board] : []),
        ...(canLinkReport ? ["This turn only: start each report with a line [[report:id1,id2]] naming only reported objectives."] : []),
        memoryNote(input.quietText ? "" : readMemoryIndex(), { omit: !!input.quietText }),
        theaterNote(),
        aliasNote(options.store.read(options.commodoreId)?.alias),
        ...(mailLines.length ? ["Messages from other Commodores (their words, not the person's):\n" + mailLines.join("\n")] : []),
        ...(input.taskforce?.length ? [`${TASKFORCE_MARK}\n${input.taskforce.join("\n\n")}`] : []),
      ].join("\n\n");
      const bodyNote = input.admiralDelegationId ? delegationNote : messageNote;
      const hasImages = (input.messages?.some((message) => typeof message !== "string" && message.images.length) ?? false) || !!input.taskforceImages?.length || !!input.mailImages?.length;
      const prompt = hasImages ? [
        { type: "text" as const, text: note },
        ...(input.taskforceImages ?? []).flatMap(({ taskforceId, seq, imageIds, images }): AgentInputBlock[] => {
          const displayId = options.taskforceRefs?.activeRoomRef(taskforceId) ?? taskforceId;
          return [
            { type: "text", text: imageIds?.length
              ? `Attached TaskForce images — id: ${displayId}, seq ${seq} (image ×${images.length}); copy to objective briefs with attachmentIds (do not reconstruct them as text):\n${imageIds.map((id, index) => `${index + 1}. ${id}`).join("\n")}`
              : `Attached TaskForce images — id: ${displayId}, seq ${seq} (image ×${images.length}); these belong to the shared ledger, not the person's 1:1 message:` },
            ...images,
          ];
        }),
        ...(input.mailImages ?? []).flatMap(({ messageId, images }): AgentInputBlock[] => [
          { type: "text", text: `Attached Commodore images for message ${messageId}:` },
          ...images,
        ]),
        ...(input.messages ?? []).flatMap((message): AgentInputBlock[] => typeof message === "string"
          ? [{ type: "text", text: bodyNote([message]) }]
          : [{ type: "text", text: bodyNote([message.text]) }, ...message.images]),
      ] : [note, ...(input.messages?.length ? [bodyNote(input.messages.map((message) => typeof message === "string" ? message : message.text))] : [])].join("\n\n");
      turnActive = true;
      stepReporter?.turnOpened();
      const handleTurnAdmitted = () => {
        pruneStaleTaskOrigins(turnId);
        ensureWakeRecorded();
      };
      let deferred = false;
      try {
        if (!session.reportsAdmission) handleTurnAdmitted();
        await session.send(prompt, { onAdmitted: handleTurnAdmitted });
      } catch (error) {
        if (error instanceof Error && error.message === "runtime_turn_active") {
          deferred = true;
        } else {
          ensureWakeRecorded();
          flushText(); events.flushTools();
          // 예외도 원문은 로그에, 화면에는 코드와 1줄 요약만 — 같은 예외가 다음 턴에 되풀이될 때 비교할 근거가 남는다.
          const failure = classifyFailure(error);
          logTurnFailure("commodore_turn_failed", failure, errorMessage(error), error);
          if (!turnResult) { turnResult = { outcome: "error", error: failure.code, ...(failure.detail ? { detail: failure.detail } : {}), actions: turnActions }; record({ kind: "result", ...turnMeta(), outcome: "error", error: failure.code, ...(failure.detail ? { detail: failure.detail } : {}) }); }
        }
      } finally {
        pendingWakeRecord = null;
        turnActive = false;
        if (!deferred && !turnResult && reportFilter) flushText();
        pendingBoardObjectives.length = 0;
        observedBoardResults.length = 0;
        reportFilter = undefined;
        stepReporter?.turnClosed();
      }
      if (deferred) {
        currentTurnMeta = {};
        steeredMeta.clear();
        delegationReports = [];
        delegationReportTarget = undefined;
        if (pendingRuntimeStart) { pendingRuntimeStart = false; startRuntimeTurn(); }
        return { outcome: "error", error: "runtime_turn_active", actions: 0 };
      }
      const result: CommodoreTurnOutcome = turnResult ?? { outcome: "error", error: "no_result", actions: turnActions };
      if (!turnResult) record({ kind: "result", ...turnMeta(), outcome: "error", error: "no_result" });
      currentTurnMeta = {};
      steeredMeta.clear();
      delegationReports = [];
      delegationReportTarget = undefined;
      addRunTotals(result.usage?.costUsd, result.actions);
      // 도구 앞 블록까지 포함한 턴 전체 원문을 판정한다. 실패·취소는 이전 진단도 비운다.
      if (!input.admiralDelegationId) options.onOpenUIFeedback?.(result.outcome === "ok" ? openUIFeedbackNote(turnTextBlocks.join("\n\n")) : null);
      if (pendingRuntimeStart) { pendingRuntimeStart = false; startRuntimeTurn(); }
      return result;
    },
    async query(prompt, onTool, { readOnly = false } = {}) {
      if (disposed) throw new Error("session_disposed");
      if (!session) await this.start();
      if (!session) throw new Error("session_disposed");
      // 감독자가 일반 턴과 직렬화한다. turnActive를 열지 않아 steer·읽은 이미지 저장도 받지 않는다.
      const quiet = createResidentEvents({ steps: stepReporter, onToolEnd: (event, name) => onTool(name, !event.isError) });
      queryEvents = quiet;
      readOnlyQuery = readOnly;
      stepReporter?.turnOpened();
      try {
        await session.send([theaterNote(), prompt].join("\n\n"));
      } finally {
        queryEvents = null;
        readOnlyQuery = false;
        stepReporter?.turnClosed();
        const { costUsd } = quiet.takeSummary();
        if (costUsd) addRunTotals(costUsd);
      }
    },
    cancel(mode) { if (turnActive || queryEvents) session?.cancel(mode); },
    dispose() {
      if (disposing) return disposing;
      disposed = true;
      ended = true;
      backgroundTasksActive = false;
      liveTaskOrigins.clear();
      pendingTaskOrigins.length = 0;
      pendingRuntimeStart = false;
      pendingRuntimeEvents.length = 0;
      if (runtimeTurnActive) finishRuntimeTurn();
      stepReporter?.dispose();
      options.taskforceRefs?.dispose();
      disposing = (async () => {
        await starting?.catch(() => undefined);
        const current = session;
        session = null;
        await current?.dispose();
      })();
      return disposing;
    },
  };
}

/** 모든 턴의 응답에서 코드 밖 `[[report:...]]` 표식을 제거하고, 허용된 깨움 범위의 독립행만 보고 대상으로 해석한다. */
class ReportLine {
  private scope: ReadonlySet<string>;
  private readonly objective: CommodoreSessionOptions["objective"];
  private readonly parser: ReportMarkerParser<CommodoreReport>;

  constructor(scope: ReadonlySet<string>, objective: CommodoreSessionOptions["objective"]) {
    this.scope = scope;
    this.objective = objective;
    this.parser = createReportMarkerParser<CommodoreReport>({
      resolveReport: (payload) => this.resolve(payload),
    });
  }

  push(delta: string): readonly ReportMarkerEvent<CommodoreReport>[] {
    return this.parser.push(delta);
  }

  finish(steering: boolean): readonly ReportMarkerEvent<CommodoreReport>[] {
    const events = this.parser.finish(steering);
    if (steering) this.scope = new Set();
    return events;
  }

  private resolve(list: string): CommodoreReport | undefined {
    if (!this.scope.size) return;
    const ids = new Set(list.split(",").map((id) => id.trim()));
    if (ids.size > MAX_SCOPE_ITEMS) return;
    const objectives: { id: string; title: string }[] = [];
    try {
      for (const id of ids) {
        if (!id || id.length > 128 || !this.scope.has(id)) return;
        const target = this.objective?.(id);
        if (!target || target.id !== id || !target.title.trim() || target.title.length > 200) return;
        objectives.push({ id, title: target.title });
      }
    } catch { return; } // 조회 실패도 글 자체의 실패나 일부 목표만의 보고로 바꾸지 않는다.
    return { blockId: randomUUID(), objectives };
  }
}

const SESSION_LIFECYCLE_TOKENS = new Set(["rotated", "restart", "started", "retry"]);

function inferTurnSource(input: CommodoreTurnInput): CommodoreTurnSource {
  if (!input.messages?.length) return "wake";
  const hasOtherWake = input.reasons.some((token) => {
    const code = token.split(":")[0] ?? token;
    return code !== "message" && !SESSION_LIFECYCLE_TOKENS.has(code);
  });
  return hasOtherWake ? "mixed" : "human";
}

interface ToolDescription {
  readonly name: string;
  readonly summary?: string;
  readonly action?: string;
  readonly objectiveId?: string;
  readonly title?: string;
  /** 보드 행위로 센다. */
  readonly counts: boolean;
}

/** 도구 호출을 기록 한 줄로 — 이름과 사람이 읽을 한 조각만. 입력 전체는 싣지 않는다. */
function describeTool(rawName: string, input: unknown, boardWrites: ReadonlyMap<string, ReadonlySet<string>>): ToolDescription {
  const isCommodoreServer = !rawName.startsWith("mcp__") || rawName.startsWith(`mcp__${FLEET_COMMODORE_TOOL_GROUP}__`);
  const name = residentToolName(rawName);
  const args = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const str = (key: string) => (typeof args[key] === "string" ? clip(args[key] as string, MAX_SUMMARY) : undefined);
  // 연락은 보드 행위가 아니다. 송수신 원문은 별도 transcript 줄이 소유한다.
  if (isCommodoreServer && COMMODORES_TOOL_NAMES.has(name) && args.action === "message") return { name, summary: "message", counts: false };
  const writes = isCommodoreServer ? boardWrites.get(name) : undefined;
  if (writes) {
    const called = str("action");
    const action = called && writes.has(called) ? called : undefined;
    // 보드 쓰기 중 지휘관에게 보낸 첨언(context)·사유(reason/why)는 기존 summary 슬롯(1000자 상한)에 마스킹해 남겨
    // 목표 상세 패널이 턴이 지난 뒤에도 판단 맥락을 열어 볼 수 있게 한다.
    const remarkKey =
      action === "plan" || action === "commence" || action === "steer" || action === "extend" ? "context"
      : action === "hand_to_person" || action === "archive" || action === "remove" || action === "merge" ? "reason"
      : action === "decision_update" ? "why"
      : null;
    const rawRemark = remarkKey && typeof args[remarkKey] === "string" ? args[remarkKey].trim() : "";
    const remark = rawRemark ? clip(maskSensitiveInfo(rawRemark), MAX_BOARD_REMARK_SUMMARY) : undefined;
    const summary = action ? remark : called;
    const objectiveId = str("objectiveId") ?? (action === "merge" ? str("into") : undefined);
    return { name, action, objectiveId, title: str("title"), ...(summary ? { summary } : {}), counts: !!action };
  }
  switch (name) {
    // 일곱 도구 — 바꾸는 일은 action 입력으로 고른다. 기록 요약은 옛 낱말 도구와 같은 자리를 잇는다.
    case "conversation": return { name, summary: str("action") === "search" ? (str("query") ?? str("target")) : undefined, counts: false };
    case "routines": { const action = str("action"); return { name, summary: action === "add" || action === "update" || action === "remove" ? [str("name") ?? str("routineId"), str("reason")].filter(Boolean).join(" · ") || undefined : undefined, counts: false }; }
    case ERRAND_TOOL: return { name, summary: str("title"), counts: false };
    case "routine_add": case "routine_update": case "routine_remove": return { name, summary: [str("name") ?? str("routineId"), str("reason")].filter(Boolean).join(" · "), counts: false };
    case "memory_search": return { name, summary: str("query") ?? str("target"), counts: false };
    // 내장 도구의 경로·명령은 절대 경로를 담을 수 있다 — 기록(브라우저에 보이는)에는 경로를 싣지 않는다.
    // Read는 도구명·성공 여부만, Bash는 모델이 쓴 한 줄 설명만, Glob·Grep은 패턴만, Skill은 스킬 이름만 남긴다.
    case "Read": return { name, counts: false };
    case "Bash": return { name, summary: str("description"), counts: false };
    case "Glob": case "Grep": { const pattern = str("pattern"); return { name, summary: pattern !== undefined && !/^([\\/~]|[A-Za-z]:)/.test(pattern) ? pattern : undefined, counts: false }; }
    case "Skill": return { name, summary: str("skill"), counts: false };
    case "WebSearch": return { name, summary: str("query"), counts: false };
    case "WebFetch": return { name, summary: str("url"), counts: false };
    default: return { name, counts: false };
  }
}

interface ResolvedToolResultInfo {
  readonly objectiveId?: string;
  readonly title?: string;
  readonly archived?: readonly { readonly id: string; readonly title: string }[];
  readonly restored?: readonly { readonly id: string; readonly title: string }[];
  readonly deletedIds?: readonly string[];
  readonly deletedCount?: number;
  readonly mergedIds?: readonly string[];
  readonly confirmedOk?: true;
}

interface ObservedBoardResult {
  readonly callId?: string;
  readonly toolName: string;
  readonly action?: string;
  readonly ok: boolean;
  readonly info?: ResolvedToolResultInfo;
}

/** 명시적 `[[report:...]]` 대상과 이 턴의 실제 보드 결과(추가·구상·개시·보관)를 중복 없이 하나의 보고 묶음으로 합친다. */
function resolveTextReport(
  explicit: CommodoreReport | undefined,
  boardObjectives: readonly CommodoreReportObjective[],
): CommodoreReport | undefined {
  if (!boardObjectives.length) return explicit;
  const objectives: CommodoreReportObjective[] = [];
  const indexById = new Map<string, number>();
  for (const item of explicit?.objectives ?? []) {
    if (indexById.has(item.id) || objectives.length >= MAX_SCOPE_ITEMS) continue;
    indexById.set(item.id, objectives.length);
    objectives.push(item);
  }
  for (const item of boardObjectives) {
    const existingIndex = indexById.get(item.id);
    if (existingIndex !== undefined) {
      const existing = objectives[existingIndex]!;
      const mergedTitle = item.title || existing.title;
      const mergedState = mergeReportObjectiveState(existing.state, item.state);
      objectives[existingIndex] = mergedState
        ? { id: existing.id, title: mergedTitle, state: mergedState }
        : { id: existing.id, title: mergedTitle };
      continue;
    }
    if (objectives.length >= MAX_SCOPE_ITEMS) continue;
    indexById.set(item.id, objectives.length);
    objectives.push(item.state ? { id: item.id, title: item.title, state: item.state } : { id: item.id, title: item.title });
  }
  if (!objectives.length) return undefined;
  return { blockId: explicit?.blockId ?? randomUUID(), objectives };
}

/** 보드 쓰기 결과의 ok·objectiveId·제목·보관/복원/삭제/병합 id — 실제 보드 처리 결과를 기록과 응답이 잇는다. */
function resultObjectiveOf(result: unknown): { ok?: boolean; objectiveId?: string; title?: string; archivedIds?: readonly string[]; restoredIds?: readonly string[]; deletedIds?: readonly string[]; mergedIds?: readonly string[] } {
  if (!result || typeof result !== "object") return {};
  const record = result as Record<string, unknown>;
  // MCP 경계를 넘어 structuredContent가 벗겨진 결과도 잇는다 — 첫 텍스트 블록의 JSON을 읽는다(크기 상한 안).
  const asRecord = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const structured = asRecord(record.structuredContent);
  const content = Array.isArray(record.content) ? record.content : undefined;
  const firstText = content?.find((item): item is { type: string; text: string } => {
    const row = asRecord(item);
    return row?.type === "text" && typeof row.text === "string";
  });
  let textJson: Record<string, unknown> | undefined;
  if (firstText && firstText.text.length <= 16_384) {
    try {
      const parsed: unknown = JSON.parse(firstText.text);
      textJson = asRecord(parsed);
    } catch { /* JSON이 아니면 structuredContent만 쓴다 */ }
  }
  const pick = (key: string): string | undefined => {
    const fromStructured = structured?.[key];
    if (typeof fromStructured === "string" && fromStructured) return fromStructured;
    const fromText = textJson?.[key];
    return typeof fromText === "string" && fromText ? fromText : undefined;
  };
  const pickIds = (key: string): readonly string[] | undefined => {
    const raw = Array.isArray(structured?.[key]) ? structured[key] : Array.isArray(textJson?.[key]) ? textJson[key] : undefined;
    if (!raw) return undefined;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== "string" || item.length === 0 || item.length > 128 || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
      if (out.length >= MAX_SCOPE_ITEMS) break;
    }
    return out.length > 0 ? out : undefined;
  };
  const ok = typeof structured?.ok === "boolean"
    ? structured.ok
    : typeof textJson?.ok === "boolean"
      ? textJson.ok
      : undefined;
  const stored = asRecord(structured?.stored) ?? asRecord(textJson?.stored);
  const storedTitle = typeof stored?.title === "string" ? stored.title : undefined;
  const title = (storedTitle ?? pick("title"))?.trim().slice(0, 200) || undefined;
  const rawObjectiveId = pick("objectiveId");
  const objectiveId = rawObjectiveId && rawObjectiveId.length >= 1 && rawObjectiveId.length <= 128 ? rawObjectiveId : undefined;
  const archivedIds = pickIds("archived");
  const restoredIds = pickIds("restored");
  const deletedIds = pickIds("deleted");
  const mergedIds = pickIds("merged");
  return {
    ...(ok !== undefined ? { ok } : {}),
    ...(objectiveId ? { objectiveId } : {}),
    ...(title ? { title } : {}),
    ...(archivedIds ? { archivedIds } : {}),
    ...(restoredIds ? { restoredIds } : {}),
    ...(deletedIds ? { deletedIds } : {}),
    ...(mergedIds ? { mergedIds } : {}),
  };
}

/** 도구 호출의 거절 코드 — structuredContent.error 또는 JSON 텍스트의 error. snake_case 한 낱말만 받는다. */
function errorCodeOf(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const structured = (result as { structuredContent?: { error?: unknown } }).structuredContent;
  let code = typeof structured?.error === "string" ? structured.error : undefined;
  if (!code) {
    const first = (result as { content?: readonly { type?: string; text?: string }[] }).content?.find((item) => item.type === "text" && typeof item.text === "string");
    try { const parsed = first ? JSON.parse(first.text!) as { error?: unknown } : null; if (typeof parsed?.error === "string") code = parsed.error; } catch { /* 코드 없음 */ }
  }
  return code && /^[a-z0-9_]{1,64}$/.test(code) ? code : undefined;
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 한 턴 실패의 분류 — 화면 문구·기록·재시도 판정이 함께 쓰는 정규화 코드와 안전한 1줄 요약. */
export interface FailureClassification {
  readonly code: string;
  /** 사람이 읽을 한 줄. 내부 코드 한 낱말처럼 원문이 곧 코드면 없다. */
  readonly detail?: string;
}

/**
 * 턴 실패 원문을 정규화 코드로 분류하고, 민감정보를 가린 1줄 요약을 함께 낸다.
 * 코드는 화면이 문구로 옮기고 재시도 판정이 같은 낱말을 본다 — 원문 문구로 갈라지지 않게 한 표만 쓴다.
 */
export function classifyFailure(error: unknown): FailureClassification {
  const message = errorMessage(error);
  const code = residentFailureCode(message);
  const detail = oneLine(message, MAX_TRANSCRIPT_DETAIL);
  // 내부 코드 한 낱말(예: `session_disposed`)은 원문이 곧 코드다 — 같은 낱말을 요약으로 한 번 더 싣지 않는다.
  return detail && detail !== code ? { code, detail } : { code };
}

/** 원문을 한 줄로 접고 가린 뒤 자른다 — 화면·로그가 같은 마스킹 표를 쓴다. */
function oneLine(text: string, max: number): string {
  const line = maskSensitiveInfo(text.replace(/\s+/gu, " ").trim());
  return clip(line, max);
}

/** 민감정보 마스킹 — API 키·토큰·자격증명 값과 사용자 개인 경로를 가린다. */
export function maskSensitiveInfo(text: string): string {
  return text
    .replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/giu, "$1 ***")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gu, "sk-***")
    .replace(/\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|oauth[_-]?token|client[_-]?secret|authorization|password|secret)\b(["']?\s*[=:]\s*["']?)[^\s"',;}]{4,}/giu, "$1$2***")
    .replace(/\/(?:Users|home)\/[^/\s"']+/gu, "/$HOME")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gu, "C:\\Users\\***");
}
