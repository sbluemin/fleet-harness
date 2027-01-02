import type { ObjectiveRuntimeState } from "@fleet-console/protocol/features/execution/shared/runtime-state";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ComponentType, ReactNode } from "react";
import type { ConsoleLocale } from "@fleet-console/i18n";

import type { CommodoreClientHost } from "../../commodore/shared/contracts/client.js";
import type { ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
import type { ObjectiveRecord } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type {
  WorldActorSpec,
  WorldAdmiralLiveState,
  WorldApprovalDecision,
  WorldChatFeedEntry,
  WorldCommandBoardSummary,
  WorldCommodoreMemoryState,
  WorldCommodoreRow,
  WorldFollowupAdoptResult,
  WorldMemoryConsolidationResult,
  WorldMissionItem,
  WorldPersonDecision,
  WorldQuestBoardData,
  WorldQuestBoardTab,
  WorldRoutineTranscriptSignal,
  WorldTaskforceLiveSnapshot,
  WorldTaskforceSummary,
  WorldTheaterMetrics,
  WorldTrophyHallSection,
  WorldTrophyVillageRollup,
} from "../shared/world-types.js";
import type { WorldAssetHost } from "./world-assets.js";

/**
 * 코어가 `features/the-world`에 명시적으로 주입하는 의존성 객체.
 *
 * 타 피처의 내부 구현 경로를 직접 import하지 않고 공개 계약과 주입 포트만 소비한다.
 */
export type WorldConversationInitialIntent = "chat" | "goals" | "map" | null;

export type WorldObjectiveDetailSection =
  | "brief"
  | "members"
  | "criteria"
  | "missions"
  | "evidence"
  | "followup";

export type WorldObjectiveDetailIntent = "detail" | "review" | "results" | "followup";

export interface WorldOpenObjectiveDetailRequest {
  readonly objectiveId: string;
  readonly commodoreId?: string | null | undefined;
  readonly section?: WorldObjectiveDetailSection | undefined;
  readonly intent?: WorldObjectiveDetailIntent | undefined;
  readonly missionId?: string | undefined;
  readonly onReturn?: (() => void) | undefined;
}

export interface WorldSurfaceObjectiveDetailRequest {
  readonly objectiveId: string;
  readonly commodoreId?: string | null | undefined;
  readonly section?: WorldObjectiveDetailSection | undefined;
  readonly intent?: WorldObjectiveDetailIntent | undefined;
  readonly openerKey?: string | undefined;
  readonly fallbackSelector?: string | undefined;
  readonly returnToWorld?: boolean | undefined;
  readonly questBoardContext?: {
    readonly tab: WorldQuestBoardTab;
    readonly commodoreId?: string | null | undefined;
    readonly section?: WorldTrophyHallSection | null | undefined;
  } | undefined;
}

export type WorldSurfaceObjectiveDetailHandler = (
  request: WorldSurfaceObjectiveDetailRequest,
) => void;

export type WorldCommodoreInboxPageId = "routines" | "settings";

export interface WorldOpenCommodoreInboxRequest {
  readonly commodoreId: string;
  readonly pageId: WorldCommodoreInboxPageId;
  readonly onReturn?: (() => void) | undefined;
}

export interface WorldSurfaceCommodoreInboxRequest {
  readonly commodoreId: string;
  readonly pageId: WorldCommodoreInboxPageId;
  readonly openerKey?: string | undefined;
  readonly fallbackSelector?: string | undefined;
}

export type WorldSurfaceCommodoreInboxHandler = (
  request: WorldSurfaceCommodoreInboxRequest,
) => void;

export interface WorldMessageResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

/** 월드에 선 모든 머신의 목표 묶음을 하나로 이은 것. */
export interface WorldClusterSource {
  readonly subscribe: (listener: () => void) => () => void;
  readonly get: () => readonly ObjectiveCluster[];
}

/** 월드는 함대에 하나고, 그 안에는 모든 머신의 사령관이 선다. */
export interface WorldFleetPort {
  /** 안쪽이 대표의 월드와 모든 머신의 얼굴·목표를 읽게 감싼다. */
  readonly Scope: ComponentType<{ readonly children: ReactNode }>;
  /** 닿는 머신이 다 모였는가. 오래 걸리면 기다리지 않고 참이 된다. */
  readonly useGathered: () => boolean;
}

export interface TheWorldCoreDeps {
  readonly fleet?: WorldFleetPort;
  readonly commodore: CommodoreClientHost;
  readonly readCommodores: () => readonly WorldCommodoreRow[];
  readonly subscribeCommodores: (listener: () => void) => () => void;
  readonly clusters: WorldClusterSource;
  readonly readObjectiveRecords: () => readonly ObjectiveRecord[];
  readonly readOwnObjectiveRuntime?: () => Readonly<Record<string, ObjectiveRuntimeState>>;
  readonly subscribeObjectiveRecords: (listener: () => void) => () => void;
  readonly getViewedCommodoreId: () => string | null;
  readonly getActiveObjectiveId: () => string | null;
  readonly getViewedObjectiveId?: (() => string | null) | undefined;
  readonly getActiveTaskforceId?: (() => string | null) | undefined;
  readonly isReducedMotion: () => boolean;
  readonly isLowerUnfocusedFrameRate: () => boolean;
  readonly getAvatarFuzz: () => number;
  readonly openCommodoreInConsole: (
    commodoreId: string,
    options?: { readonly tab?: "log" | "info" | "memory" | "settings" | "goals" },
  ) => void;
  readonly openObjectiveInConsole: (commodoreId: string, objectiveId: string) => void;
  readonly sendMessageToCommodore: (commodoreId: string, text: string) => Promise<WorldMessageResult>;
  readonly sendMessageToObjective: (objectiveId: string, text: string) => Promise<WorldMessageResult>;
  readonly closeCommandBoard?: (() => void) | undefined;
}

export interface WorldObjectiveLiveSummary {
  readonly status: "criteria" | "review" | "active" | "fresh" | "done";
  readonly doneMissions: number;
  readonly totalMissions: number;
  readonly pendingCriteria: number;
}

export interface TheWorldBridgeDeps {
  readonly ensureCommodoreTranscript: (commodoreId: string) => void;
  readonly ensureObjectiveTimeline: (rootObjectiveId: string) => void;
  /** 월드 안의 폴더 이름(`worldTheaterId`)으로 찾는다. */
  readonly readTheaterMetrics: () => Readonly<Record<string, WorldTheaterMetrics>>;
  readonly subscribeTheaterMetrics: (listener: () => void) => () => void;
  readonly isTheaterMetricsLoading: () => boolean;
  readonly ensureTheaterMetrics: (options?: { readonly refresh?: boolean }) => Promise<void>;
  readonly useWorldChatFeed: (actors: readonly WorldActorSpec[]) => readonly WorldChatFeedEntry[];
  readonly renderChatMarkdown: (entry: WorldChatFeedEntry, language: ConsoleLocale) => ReactNode;
  readonly useWorldQuestBoard: (
    actors: readonly WorldActorSpec[],
    missions?: readonly WorldMissionItem[],
  ) => WorldQuestBoardData;
  readonly openCreateCommodore: () => void;
  readonly openApprovals: () => void;
  readonly closeApprovals?: (() => void) | undefined;
  readonly toggleApprovals?: (() => void) | undefined;
  readonly isApprovalsOpen?: (() => boolean) | undefined;
  readonly subscribeApprovalsOpen?: ((listener: () => void) => () => void) | undefined;
  /** 월드가 앞에 있는 동안 왼쪽 목록의 「결정」이 월드의 서랍을 여닫게 한다. 되돌리는 함수를 준다. */
  readonly hostApprovals?: (() => () => void) | undefined;
  readonly usePersonDecisions?: (() => readonly WorldPersonDecision[]) | undefined;
  /** 「결정」 한 건의 답하는 칸. 콘솔의 「결정」(`person`)과 제독 지휘실(`admiral`)이 쓰는 부품 그대로다. */
  readonly renderDecision?: ((source: "person" | "admiral", key: string) => ReactNode) | undefined;
  /** 세션별 실시간 작업 여부·계열(`step`)과 정규화·마스킹 1줄 도구 요약(`detail`) 조회·구독. */
  readonly getSessionWorkStep?: ((sessionId: string) => {
    readonly working: boolean;
    readonly step: string | null;
    readonly detail: string | null;
  }) | undefined;
  readonly subscribeSessionWorkSteps?: ((listener: () => void) => () => void) | undefined;
  /** 인월드 원클릭 권한 승인 응답(`POST /api/v1/approvals/answer`). */
  readonly answerApproval?: ((id: string, decision: WorldApprovalDecision) => Promise<void>) | undefined;
  /** 공용 `ApprovalCard`·`ApprovalBrowserHandoffCard`(approval-surface 단일 카드) 재사용 포트. */
  readonly renderApprovalCard?: ((props: {
    readonly approvalId: string;
    readonly actions?: ReactNode | undefined;
    readonly onOpenBrowserTab?: (() => void) | undefined;
    readonly onAnswered?: (() => void) | undefined;
  }) => ReactNode) | undefined;
  /** 기존 2D 승인 카드의 단어 단위 Diff 뷰 재사용 포트. */
  readonly renderApprovalDiff?: ((props: {
    readonly now: string | null;
    readonly after: string | null;
    readonly nowLabel: string;
    readonly afterLabel: string;
    readonly none: string;
  }) => ReactNode) | undefined;
  /** 기존 2D 승인 카드의 카운트다운 링 재사용 포트. */
  readonly renderApprovalLifeRing?: ((props: {
    readonly seconds?: number | undefined;
    readonly total?: number | undefined;
  }) => ReactNode) | undefined;
  readonly useWorldTaskforces?: (() => readonly WorldTaskforceSummary[]) | undefined;
  readonly useWorldTaskforceLive?: ((taskforceId: string | null) => WorldTaskforceLiveSnapshot | null) | undefined;
  readonly renderTaskforceConversation?: ((props: {
    readonly taskforceId: string;
    readonly onOpenObjective: (commodoreId: string, objectiveId: string) => void;
  }) => ReactNode) | undefined;
  readonly openTaskforceInConsole?: ((taskforceId: string) => void) | undefined;
  readonly openCreateTaskforce?: ((options?: {
    readonly preselectedMembers?: readonly string[] | undefined;
    readonly initialName?: string | undefined;
    readonly initialTopic?: string | undefined;
    readonly memberGroups?: readonly {
      readonly id: string;
      readonly label: string;
      readonly memberIds: readonly string[];
      readonly meta?: string | undefined;
    }[] | undefined;
    readonly memberGroupsLabel?: string | undefined;
    readonly onCreated?: ((taskforceId: string) => void) | undefined;
  }) => void) | undefined;
  readonly syncSelectedCommodoreInConsole?: ((commodoreId: string) => void) | undefined;
  readonly syncSelectedTaskforceInConsole?: ((taskforceId: string) => void) | undefined;
  readonly syncSelectedObjectiveInWorld?: ((commodoreId: string, objectiveId: string) => void) | undefined;
  readonly useWorldCommandBoardCounts?: (() => WorldCommandBoardSummary) | undefined;
  readonly openCommandBoardInConsole?: ((commodoreId?: string) => void) | undefined;
  /** 콘솔 기존 목표 상세 패널(`openObjectiveDetail`)의 해당 섹션·검토 위치로 직접 이동한다. */
  readonly openObjectiveDetailInConsole?: ((request: WorldOpenObjectiveDetailRequest) => void) | undefined;
  /** 더 월드로 복귀하거나 콘솔 이동으로 넘어갈 때 남은 일회성 복귀 훅을 비운다. */
  readonly clearObjectiveDetailReturn?: (() => void) | undefined;
  /** 구역 소유자의 콘솔 인박스 페이지(`routines`·`settings`)로 직접 이동하고 닫을 때 복귀 훅을 연결한다. */
  readonly openCommodoreInboxInConsole?: ((request: WorldOpenCommodoreInboxRequest) => void) | undefined;
  /** 더 월드 복귀 시 남은 인박스 일회성 복귀 훅을 비운다. */
  readonly clearCommodoreInboxReturn?: (() => void) | undefined;
  /** 사령관 대화에서 특정 질문(`askId`) 카드로 1회 펼침·스크롤·초점을 요청한다. */
  readonly focusCommodoreAsk?: ((commodoreId: string, askId: string) => void) | undefined;
  /** 더 월드 사령관 대화의 일회성 질문 초점 요청을 비운다. */
  readonly clearCommodoreAskFocus?: (() => void) | undefined;
  /** 콘솔 이벤트 스트림 연결(온라인) 상태 — 루틴 즉시 실행·변경 가드를 콘솔과 일치시킨다. */
  readonly useCommodoreOnline?: (() => boolean) | undefined;
  readonly useWorldObjectiveSnapshots?: (() => Readonly<Record<string, WorldObjectiveLiveSummary>>) | undefined;
  /** 콘솔 목표 상세 패널에서 읽은 목표별 워터마크(`objectiveId -> readAt ms`)를 구독한다. */
  readonly useObjectiveReadWatermarks?: (() => ReadonlyMap<string, number>) | undefined;
  /** 사령관별 완료 성과·PR·봉인 결과물·열린 후속 안건 집계를 동기 조회한다(3D 마을 기념비·투영용). */
  readonly readTrophyVillageRollups?: (() => Readonly<Record<string, WorldTrophyVillageRollup>>) | undefined;
  /** 완료·보관 포함 목표 저장소 변경을 구독한다. */
  readonly subscribeTrophyObjectives?: ((listener: () => void) => () => void) | undefined;
  /** 지정한 사령관들의 완료·보관 목표를 기존 공개 `/finished` API로 1회 수화한다. */
  readonly ensureFinishedObjectivesForCommodores?: ((commodoreIds: readonly string[]) => void) | undefined;
  /** 기존 공개 `POST /api/v1/objectives/followup/adopt` API로 열린 후속 안건을 채택한다. */
  readonly adoptObjectiveFollowup?: ((
    objectiveId: string,
    candidateId: string,
    rev: number,
    language: ConsoleLocale,
  ) => Promise<WorldFollowupAdoptResult>) | undefined;
  /** 기존 공개 `POST /api/v1/objectives/followup/discard` API로 열린 후속 안건을 폐기한다. */
  readonly discardObjectiveFollowup?: ((
    objectiveId: string,
    candidateId: string,
    language: ConsoleLocale,
  ) => Promise<WorldMessageResult>) | undefined;
  /** 기존 공개 `POST /api/v1/objectives/followup/retry` API로 실패·확인 중 후속 배치를 재시도/재확인한다. */
  readonly retryObjectiveFollowup?: ((
    objectiveId: string,
    batchId: string,
    candidateId: string,
    language: ConsoleLocale,
  ) => Promise<WorldMessageResult>) | undefined;
  /** 공용 2단계 폐기 버튼(`FollowupDiscardButton`)을 인월드 전과관에 주입한다. */
  readonly renderFollowupDiscardButton?: ((props: {
    readonly candidateId: string;
    readonly title: string;
    readonly language: ConsoleLocale;
    readonly disabled?: boolean | undefined;
    readonly busy?: boolean | undefined;
    readonly className?: string | undefined;
    readonly onDiscard: () => void;
  }) => ReactNode) | undefined;
  /** 공용 후속 배치 결과(`FollowupBatchResults`)를 원본 목표 상태로 실시간 공유·렌더한다. */
  readonly renderFollowupBatchResults?: ((props: {
    readonly objectiveId: string;
    readonly language: ConsoleLocale;
    readonly onRetry: (batchId: string, candidateId: string) => void;
    readonly onOpenObjective: (objectiveId: string) => void;
    readonly getOpenTargetOpenerKey?: ((targetObjectiveId: string) => string | undefined) | undefined;
  }) => ReactNode) | undefined;
  /** 기존 `EvidenceTextContent` 정화·마크다운 뷰어를 인월드 전과관 미리보기 포트로 제공한다. */
  readonly renderEvidencePreview?: ((props: {
    readonly objectiveId: string;
    readonly resultId: string;
    readonly evidenceId: string;
    readonly fileName: string;
    readonly language: ConsoleLocale;
    readonly plain?: boolean | undefined;
  }) => ReactNode) | undefined;
  /** 기존 Console 루틴 일시정지/재개 직접 HTTP API(`POST /api/v1/commodore/routine-toggle`). */
  readonly toggleCommodoreRoutine?: ((commodoreId: string, routineId: string, enabled: boolean) => Promise<void>) | undefined;
  /** 기존 Console 루틴 삭제 직접 HTTP API(`POST /api/v1/commodore/routine-remove`). */
  readonly removeCommodoreRoutine?: ((commodoreId: string, routineId: string) => Promise<void>) | undefined;
  /** 이미 로드된 사령관 기록에서 루틴 깨움/결과 신호를 비파괴로 읽는다(네트워크 요청 없음). */
  readonly getCommodoreRoutineSignal?: ((commodoreId: string) => WorldRoutineTranscriptSignal | null) | undefined;
  /** 전체 사령관의 `fleet-memory`를 통합 구독한다 (`POST /api/v1/commodore/memory`). */
  readonly useAllCommodoreMemories?: ((
    commodoreIds: readonly string[],
    options?: { readonly enabled?: boolean },
  ) => Readonly<Record<string, WorldCommodoreMemoryState>>) | undefined;
  /** 지정한 사령관들의 `fleet-memory`를 새로고침한다 (`POST /api/v1/commodore/memory`). */
  readonly refreshCommodoreMemories?: ((commodoreIds: readonly string[]) => Promise<void>) | undefined;
  /** 기존 기억 정리 라우트(`POST /api/v1/commodore/memory/consolidate`)를 1회 호출한다. */
  readonly consolidateCommodoreMemory?: ((commodoreId: string) => Promise<WorldMemoryConsolidationResult>) | undefined;
  /** 사령관 대화 입력창에 기억 인용 초안을 채우고 초점을 옮긴다(자동 전송하지 않음, 기존 초안은 보존). */
  readonly fillCommodoreChatDraft?: ((
    commodoreId: string,
    text: string,
    options?: { readonly preserveExisting?: boolean | undefined },
  ) => void) | undefined;
  /** 사령관 대화 입력창에 전송 전 초안(본문·첨부·인용)이 남아 있는지 조회한다. */
  readonly hasCommodoreChatDraft?: ((commodoreId: string) => boolean) | undefined;
  /** 사령관 대화 입력창 초안 변경을 구독한다. */
  readonly subscribeCommodoreChatDraft?: ((commodoreId: string, listener: () => void) => () => void) | undefined;
  /** 대화 서랍의 틀. 콘솔 대화와 같은 머리·도구·닫기 자리를 그리고 `children`에 본문을 둔다. */
  readonly renderConversationFrame: (props: WorldConversationFrameProps) => ReactNode;
  readonly renderActorConversation: (props: {
    readonly actor: WorldActorSpec;
    readonly inspectedObjectiveId?: string | null | undefined;
    readonly initialIntent?: WorldConversationInitialIntent | undefined;
    readonly onOpenObjective: (objectiveId: string) => void;
    readonly onOpenCommodore?: ((commodoreId: string) => void) | undefined;
    readonly onClose: () => void;
  }) => ReactNode;
  /** 인월드 목표 드로어 상단·콘솔 열기 접근 이름에 표시할 목표 제목 구독. */
  readonly useObjectiveSummary?: (objectiveId: string | null) => { readonly title: string; readonly executionMode?: ExecutionMode | undefined; } | null;
  readonly useObjectiveTitle?: ((objectiveId: string | null) => string | null) | undefined;
  /** 목표 id만으로 소유 사령관 id를 동기 해소한다(보관·완료 목표 포함). */
  readonly resolveObjectiveCommodoreId?: ((objectiveId: string) => string | null) | undefined;
  readonly renderCommodoreAsks: (
    commodoreId: string,
    askId?: string,
    onAnswered?: (askId: string) => void,
  ) => ReactNode;
  /** 단일 제독(`playerRig` = 제독) 실시간 상태·위임·질문(`openAsks`) 구독. */
  readonly useWorldAdmiralLive?: (() => WorldAdmiralLiveState) | undefined;
  readonly renderAdmiralConversation?: (() => ReactNode) | undefined;
  /** `WorldChatLog` 등 비드로어 표면에서 제독에게 즉시 지시 전송. */
  readonly sendMessageToAdmiral?: ((text: string) => Promise<WorldMessageResult>) | undefined;
  /** 제독 지휘실 질문 도크의 특정 위임 질문(`delegationId`/`askId`)으로 초점 이동. */
  readonly focusAdmiralDelegatedAsk?: ((delegationId: string, askId: string) => void) | undefined;
  /** 완료 상태 제독 확인 처리(`POST /api/v1/admiral/acknowledge`). */
  readonly acknowledgeAdmiral?: (() => Promise<void>) | undefined;
  /** 콘솔 기본 제독 탭으로 전환. */
  readonly openAdmiralInConsole?: (() => void) | undefined;
  /** 내부 오류 코드(`agent_signed_out`·`admiral_turn_failed` 등)를 콘솔 기존 안내 문구로 변환한다. */
  readonly formatErrorReason?: ((
    code: string | null | undefined,
    detail?: string | null | undefined,
  ) => string | null) | undefined;
}

export interface TheWorldBootstrapDeps extends TheWorldCoreDeps {
  /** 본체 진입 시에만 무거운 인월드 브리지(채팅·목표·메모리 호스트, 131 KB i18n)를 지연 로드한다. */
  readonly loadBridge: () => Promise<TheWorldBridgeDeps>;
  /** 월드 파일을 받아 두는 콘솔. 앞에 있는 머신이 아니라 이 컴퓨터의 콘솔이다. */
  readonly getAssetHost?: () => WorldAssetHost | null;
}

/** 대화 서랍이 지금 마주한 상대. */
export type WorldConversationPartner =
  | { readonly kind: "admiral" }
  | { readonly kind: "commodore" | "taskforce" | "objective"; readonly id: string };

export interface WorldConversationFrameProps {
  readonly partner: WorldConversationPartner;
  readonly language: ConsoleLocale;
  /** 머리 왼쪽의 단추들. */
  readonly tools: ReactNode;
  /** 머리 오른쪽의 닫기. */
  readonly close: ReactNode;
  /** 이 대화를 연 화면. 없으면 제독에게 돌아간다. */
  readonly origin: { readonly label: string; readonly icon: ReactNode; readonly onBack: () => void } | null;
  /** 작전·목표·활동을 펼친 옆 패널. */
  readonly panelOpen: boolean;
  readonly onPanelOpen: (open: boolean) => void;
  /** 머리에서 상대를 바꾼다. */
  readonly onPickAdmiral: () => void;
  readonly onPickCommodore: (commodoreId: string) => void;
  readonly onPickTaskforce: (taskforceId: string) => void;
  /** 대화 속 이름, 질문, 목표에서 연다. 연 곳으로 돌아올 수 있다. */
  readonly onOpenCommodore: (
    commodoreId: string,
    options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined },
  ) => void;
  readonly onOpenTaskforce: (taskforceId: string) => void;
  readonly onOpenObjective: (objectiveId: string, commodoreId?: string | null) => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

export type TheWorldClientDeps = TheWorldCoreDeps & TheWorldBridgeDeps;
