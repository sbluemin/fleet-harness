import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type {
  AdmiralStarState,
  AdmiralStyle,
  WorldAdmiralCape,
  WorldAdmiralTrail,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { MongleActivity, MongleRole, MongleState, QuakerMorph } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { MemoryBranch, MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { RoutineSchedule } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type {
  WorldDevelopmentTier,
  WorldDevelopmentTierCode,
  WorldMetricsResponse,
  WorldTheaterGitPulse,
  WorldTheaterGitState,
  WorldTheaterMetrics,
  WorldTheaterStatus,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import type {
  WorldDistrictStyleVariant,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
  WorldWeatherMode,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type {
  ResolvedWorldActorAppearance,
  WorldActorAppearance,
  WorldActorStateProjection,
  WorldAdmiralHat,
  WorldCommodoreActorSpec,
  WorldCommodoreGifts,
  WorldCommodoreStateProjection,
} from "./world-actor-identity.js";

export type {
  ResolvedWorldActorAppearance,
  WorldActorAppearance,
  WorldActorStateProjection,
  WorldAdmiralHat,
  WorldCommodoreActorSpec,
  WorldCommodoreGifts,
  WorldCommodoreStateProjection,
  WorldDevelopmentTier,
  WorldDevelopmentTierCode,
  WorldMetricsResponse,
  WorldTheaterGitPulse,
  WorldTheaterGitState,
  WorldTheaterMetrics,
  WorldTheaterStatus,
};

/**
 * 「더 월드 (The World)」 공유 도메인 계약.
 *
 * 호스트·React UI 계층(`surfaces/*`)과 순수 Three.js 3D 엔진(`engine/*`)이 오직 이 스냅샷과 사건 타입만으로
 * 통신해, 콘솔 채팅 리렌더와 60fps 3D 게임 루프가 서로 결합되지 않게 한다.
 */

export type WorldLifecycleState = "closed" | "diving" | "open" | "suspended" | "escaping";

export type WorldForegroundContext = "console" | "world";

export type WorldTimeMode = "realtime" | "day" | "sunset" | "night" | "cycle";

export type {
  WorldDistrictStyleVariant,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
  WorldWeatherMode,
};

export type WorldPlayerEmote = "wave" | "cheer" | "jump";

export type { WorldAdmiralCape, WorldAdmiralTrail };
export type WorldAdmiralStyle = AdmiralStyle;
export type WorldAdmiralStarState = AdmiralStarState;

/** 더 월드에서 사용자 본인이 조작하는 단일 제독(`playerRig`)의 식별자. */
export const WORLD_ADMIRAL_ACTOR_ID = "admiral:player" as const;

/** 이동·이모트 종료 후 공용 5종 대기 트릭을 시작하기까지의 기본 유휴 시간(ms). */
export const WORLD_ADMIRAL_IDLE_TRICK_DELAY_MS = 5_000 as const;

/** 데스크톱 컴패니언(PR #3642)과 공유하는 5종 제독 대기 트릭 식별자. */
export const WORLD_ADMIRAL_IDLE_TRICKS = [
  "tumble",
  "spin",
  "barrel_roll",
  "star_hop",
  "wave",
] as const;

export type WorldAdmiralIdleTrick = (typeof WORLD_ADMIRAL_IDLE_TRICKS)[number];

export interface WorldAdmiralDelegatedAskSummary {
  readonly delegationId: string;
  readonly askId: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly objectiveId?: string | undefined;
  readonly title: string;
  readonly question: string;
  readonly options?: readonly string[] | undefined;
  readonly allowCustom?: boolean | undefined;
}

export interface WorldAdmiralDelegationBeamSignal {
  readonly nonce: number;
  readonly delegationId?: string | undefined;
  readonly commodoreId: string;
  readonly kind: "delegate" | "report" | "ask";
  readonly label?: string | undefined;
}

export interface WorldAdmiralLiveState {
  readonly enabled: boolean;
  readonly starState: WorldAdmiralStarState;
  readonly starReason?: string | null | undefined;
  readonly hasError: boolean;
  readonly activeTasks: number;
  readonly working: boolean;
  readonly openAsksCount: number;
  readonly openAsksByCommodoreId: Readonly<Record<string, number>>;
  readonly openAsks: readonly WorldAdmiralDelegatedAskSummary[];
  readonly workingCommodoreIds: readonly string[];
  readonly latestBeam?: WorldAdmiralDelegationBeamSignal | null | undefined;
}

export interface WorldAdmiralRuntimeState {
  readonly enabled: boolean;
  readonly starState: WorldAdmiralStarState;
  readonly hasError: boolean;
  readonly openAsksCount: number;
  readonly openAsksByCommodoreId: Readonly<Record<string, number>>;
  readonly workingCommodoreIds: readonly string[];
  readonly suppressIdleTricks: boolean;
}

export interface WorldAdmiralTrickStatus {
  readonly activeTrick: WorldAdmiralIdleTrick | null;
  readonly controlPriorityActive: boolean;
}

export type WorldCameraMode = "follow" | "orbit";

export type WorldActorPanelMode = "chat" | "goals" | "info" | "settings";

export type WorldInteractionMode = "closed" | "radial" | "dialogue" | WorldActorPanelMode;

export type WorldChatChannel = "all" | "chat" | "system" | "action";

export type WorldChatFeedKind =
  | "player"
  | "speech"
  | "peer"
  | "system-wake"
  | "system-info"
  | "system-error"
  | "action"
  | "ask";

export interface WorldChatFeedEntry {
  readonly id: string;
  readonly at: number;
  readonly channel: "chat" | "system" | "action";
  readonly kind: WorldChatFeedKind;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorRole: MongleRole;
  readonly actorTone: IdentityTone;
  readonly ownerCommodoreName?: string | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle?: string | undefined;
  readonly targetName?: string | undefined;
  readonly badge?: string | undefined;
  readonly text: string;
  readonly detail?: string | undefined;
  /** 원본 대화가 OpenUI를 허용한 답만 발화 당시의 탐색 범위를 갖는다. */
  readonly openUIOrigin?: { readonly kind: "commodore" | "objective" | "admiral"; readonly id: string } | undefined;
  readonly streaming?: boolean | undefined;
  readonly failed?: boolean | undefined;
  readonly askId?: string | undefined;
}

export interface WorldActorConversationState {
  readonly entries: readonly WorldChatFeedEntry[];
  readonly loading: boolean;
  readonly working: boolean;
  readonly stepLabel: string | null;
  readonly hasOlder: boolean;
  readonly loadOlder: () => void;
  readonly stopTurn?: (() => Promise<void>) | undefined;
  readonly retryTurn?: (() => Promise<void>) | undefined;
  readonly skipFailed?: (() => Promise<void>) | undefined;
  readonly openAsksCount: number;
}

export type WorldActorEmote = "greet" | "cheer" | "highfive";

export type WorldChoreographyKind = "delegate" | "report" | "handoff" | "celebrate";

export interface WorldChoreographyCommand {
  readonly nonce: number;
  readonly kind: WorldChoreographyKind;
  readonly outpostId?: string | undefined;
}

export interface WorldZoneSpec {
  readonly id: string;
  readonly kind: "plaza" | "outpost" | "garden" | "village";
  readonly label: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly roofTone: IdentityTone;
  readonly commodoreId?: string | undefined;
  readonly rootObjectiveId?: string | undefined;
  readonly fullWorkshop?: boolean | undefined;
  readonly overallTier?: WorldDevelopmentTier | undefined;
  readonly districtCount?: number | undefined;
}

/**
 * 사령관 마을 내부의 개별 Theater 구역(District / Parcel).
 * 보안 불변식: 원시 파일시스템 절대경로(`path`)는 절대 싣지 않는다.
 */
export interface WorldDistrictSpec {
  readonly id: string;
  readonly villageId: string;
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly theaterId: string;
  readonly label: string;
  readonly status: WorldTheaterStatus;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly rotationY: number;
  readonly tone: IdentityTone;
  readonly fileCount: number;
  readonly dirCount: number;
  readonly totalEntries: number;
  readonly truncated: boolean;
  readonly metricsLoaded: boolean;
  readonly tier: WorldDevelopmentTier;
  readonly tierCode: WorldDevelopmentTierCode;
  /** 같은 Tier 안에서의 건축 양식 바리에이션 인덱스 (`0` 기본 / `1` B형 / `2` C형). */
  readonly styleVariant?: WorldDistrictStyleVariant | undefined;
  readonly progress01: number;
  readonly remainingToNext: number;
  readonly nextTierThreshold: number | null;
  readonly linkedObjectiveIds: readonly string[];
  /** 이 구역(또는 소속 사령관)이 현재 수행 중인 작업 단계(`edit`·`run`·`think` 등). */
  readonly activeWorkStep: string | null;
  /** 이 구역에 실제 실행 중인 세션(소속 팀 또는 단독 구역 사령관 턴)이 있는지 여부. */
  readonly hasRunningWork?: boolean | undefined;
  readonly needsAttention: boolean;
  readonly hasError: boolean;
  /** 같은 Theater를 공동 소유한 사령관 수(2 이상이면 공유 구역). */
  readonly sharedCoOwnerCount?: number | undefined;
  /** 공유 구역의 공동 소속 사령관 톤 목록(본인 톤 우선, 중복 제거). 원시 경로는 싣지 않는다. */
  readonly sharedCoOwnerTones?: readonly IdentityTone[] | undefined;
  /** 읽기 전용 bounded Git 펄스 요약(브랜치·dirty·워크트리·최근 커밋, 원시 경로 미노출). */
  readonly git?: WorldTheaterGitPulse | undefined;
}

/** Theater 구역에 꽂는 제독 작전 깃발. */
export interface WorldDispatchFlag {
  readonly districtId: string;
  readonly label: string;
  readonly createdAt: number;
}

/** 사령관별 마을(Village) — 배정된 Theater 구역들의 집합. */
export interface WorldVillageSpec {
  readonly id: string;
  readonly commodoreId: string;
  readonly label: string;
  readonly tone: IdentityTone;
  readonly biome: WorldVillageBiome;
  /** 제독이 선택한 마을 중앙 랜드마크(기본 `default`). */
  readonly landmark?: WorldVillageLandmark | undefined;
  /** 제독이 선택한 마을 문장 아이콘(기본 `star`). */
  readonly emblem?: WorldVillageEmblem | undefined;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly gateAngle: number;
  readonly overallTier: WorldDevelopmentTier;
  readonly overallTierCode: WorldDevelopmentTierCode;
  readonly maxDistrictTier: WorldDevelopmentTier;
  readonly totalFiles: number;
  readonly totalDirs: number;
  readonly totalEntries: number;
  /** 활성 등록 루틴 수 (기존 랭킹·호환 유지). */
  readonly routineCount: number;
  /** 전체 등록 루틴 수(활성 + 일시정지). 1 이상이면 마을에 루틴 풍차 배치. */
  readonly routineTotalCount?: number | undefined;
  /** 현재 루틴 실행 중 여부(마을 풍차 날개 가속·등불 오라 트리거). */
  readonly routineRunning?: boolean | undefined;
  /** 최근 루틴 실행에 확인 필요(오류·재시도 등) 여부(풍차 알림 표식 트리거). */
  readonly routineNeedsAttention?: boolean | undefined;
  /** 완료된 목표 수 (1 이상이면 마을 입구에 황금 업적 기념비 배치). */
  readonly completedObjectiveCount: number;
  /** 이 마을 사령관의 열린 후속 안건 수(전과관·3D 기념비 연계). */
  readonly openFollowupCount?: number | undefined;
  /** 이 마을 사령관의 완료/검토 PR 수(전과관·3D 기념비 연계). */
  readonly deliverablePrCount?: number | undefined;
  /** 이 마을 사령관의 봉인 결과물 수(전과관·3D 기념비 연계). */
  readonly deliverableEvidenceCount?: number | undefined;
  /** 현재 미완료 목표 수(시작 전·검토 포함). */
  readonly activeObjectiveCount: number;
  /** 실제 실행 중인 지휘관·구성원 세션이 있는 소속 목표 수. */
  readonly runningObjectiveCount?: number | undefined;
  /** 사령관 본인의 실시간 턴 실행 여부(`run.phase === "turn"`). */
  readonly commodoreRunning?: boolean | undefined;
  /** 사령관 본인의 전달 대기 여부. */
  readonly commodoreQueued?: boolean | undefined;
  /** 사령관 본인의 재시도 대기 여부(`run.phase === "retrying"`). */
  readonly isRetrying?: boolean | undefined;
  /** 소속 목표의 지휘관·구성원 중 실제 실행 중인 팀 세션이 있는지 여부. */
  readonly teamWorking?: boolean | undefined;
  /** 소속 팀의 실시간 작업 단계(`edit`·`run`·`think` 등). 없으면 null. */
  readonly teamWorkStep?: string | null | undefined;
  /** 사령관 본인의 실시간 작업 단계(`edit`·`run`·`think` 등). 대기 또는 미지정 시 null. */
  readonly workStep: string | null;
  readonly needsAttention: boolean;
  readonly hasError: boolean;
  readonly openAsksCount: number;
  readonly districts: readonly WorldDistrictSpec[];
}

export interface WorldMissionItem {
  readonly id: string;
  readonly label: string;
  readonly done: boolean;
  readonly active: boolean;
}

/** 중앙 길드 광장 북동쪽(길드 회관·풍차와 개방 통로 확보) 3D 퀘스트 게시판 좌표 및 피킹 반경. */
export const WORLD_NOTICE_BOARD_POS = {
  x: 8.6,
  z: -4.4,
  radius: 1.95,
} as const;

/** 중앙 길드 회관(함대 통합 상황실 진입점) 좌표 및 피킹 반경. */
export const WORLD_GUILD_HALL_POS = {
  x: 0,
  z: -8.8,
  radius: 3.4,
} as const;

/** 중앙 광장 모닥불 벤치(불멍 착석 시점) 좌표 및 시선 목표. */
export const WORLD_CAMPFIRE_BENCH_POS = {
  x: 5.4,
  z: 3.25,
  faceX: 5.4,
  faceZ: 1.6,
  radius: 2.3,
} as const;

/** 중앙 광장 서북쪽 「합동 작전 원탁 파빌리온 (Taskforce Roundtable)」 좌표 및 피킹 반경. */
export const WORLD_ROUNDTABLE_POS = {
  x: -11.8,
  z: -7.2,
  radius: 2.6,
  frameYaw: 0.35,
  stoolCount: 6,
  stoolRadius: 1.34,
  outerRing1Radius: 2.68,
  outerRing2Radius: 3.72,
} as const;

export interface WorldTaskforceSummary {
  readonly id: string;
  readonly name: string;
  readonly topic?: string | undefined;
  readonly memberCommodoreIds: readonly string[];
  readonly judgingCount: number;
  readonly chainPaused?: boolean | undefined;
  readonly previewText: string | null;
}

export interface WorldTaskforceLedgerEvent {
  readonly seq: number;
  readonly at: number;
  readonly speakerKind: "person" | "admiral" | "commodore" | "system";
  readonly commodoreId?: string | undefined;
  readonly systemCode?: string | undefined;
  readonly text: string;
  readonly mentions: readonly string[];
  readonly actionCount: number;
}

export interface WorldTaskforceLiveSnapshot {
  readonly id: string;
  readonly name: string;
  readonly topic: string;
  readonly memberCommodoreIds: readonly string[];
  readonly judgingCommodoreIds: readonly string[];
  readonly chainPaused: boolean;
  readonly chainCount: number;
  readonly loaded: boolean;
  readonly error: boolean;
  readonly removed: boolean;
  readonly latestEntry: WorldTaskforceLedgerEvent | null;
  readonly recentEntries: readonly WorldTaskforceLedgerEvent[];
}

export interface WorldCommandBoardSummary {
  readonly totalOpen: number;
  readonly fresh: number;
  readonly active: number;
  readonly review: number;
  readonly done: number;
  readonly overdue: number;
}

export interface WorldQuestAskSummary {
  readonly id: string;
  readonly askId: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly reason: string;
  readonly firstQuestion: string;
  readonly questionCount: number;
  readonly at: number;
  readonly objectiveId: string | null;
}

export type WorldApprovalDecision = "approve" | "reject" | "always" | "declined";

export interface WorldWorkTicker {
  /** 작업 계열 (`think`·`read`·`edit`·`run`·`fetch`·`delegate`·`text`·`compact`). */
  readonly step: string | null;
  /** 정규화·마스킹을 마친 1줄 실행 도구·단계 요약 (원시 절대경로 금지). */
  readonly label: string;
  /** 실행 중 도구 단축명(보조 분류용, 선택). */
  readonly toolName?: string | undefined;
}

export interface WorldQuestApprovalSummary {
  readonly id: string;
  readonly type: string;
  readonly createdAt: number;
  readonly expiresAt?: number | undefined;
  /** 승인과 연결된 인월드 캐릭터 ID (`commander:<id>` · `commodore:<id>` 등). */
  readonly actorId?: string | null | undefined;
  /** 연결된 사령관 ID. */
  readonly commodoreId?: string | null | undefined;
  /** 연결된 목표 ID (`computer.use` 등). */
  readonly objectiveId?: string | null | undefined;
  /** 요청 주체 또는 대상 표시명(목표 제목 · 사령관 이름). */
  readonly subjectName?: string | null | undefined;
  /** `computer.use`: 허용 요청에 포함된 도구 목록. */
  readonly tools?: readonly string[] | undefined;
  /** `computer.use`: 요청을 보낸 참여자 표시명 목록. */
  readonly requestedBy?: readonly string[] | undefined;
  /** `commodore.description`: 제안자·대상 사령관 ID·이름, 현재/제안 설명, 교체 여부. */
  readonly proposerId?: string | null | undefined;
  readonly proposerName?: string | null | undefined;
  readonly targetId?: string | null | undefined;
  readonly targetName?: string | null | undefined;
  readonly currentText?: string | null | undefined;
  readonly proposedText?: string | null | undefined;
  readonly replaced?: boolean | undefined;
  /** `browser.handoff`: 브라우저 인계 대상 스페이스·탭·요청 사유. */
  readonly browserSpaceId?: string | null | undefined;
  readonly browserTabId?: string | null | undefined;
  readonly browserTabTitle?: string | null | undefined;
  readonly browserReason?: string | null | undefined;
}

export type WorldQuestBoardTab = "urgent" | "active" | "completed" | "routines";

export type WorldTrophyHallSection = "all" | "prs" | "evidences" | "followups";

export type WorldDeliverablePrState = "unchecked" | "open" | "merged" | "closed" | "error";

export type WorldDeliverablePrErrorCode =
  | "gh_unavailable"
  | "auth_required"
  | "forbidden"
  | "not_found_or_forbidden"
  | "rate_limited"
  | "timeout"
  | "network"
  | "invalid_response"
  | "lookup_failed";

export interface WorldDeliverablePrItem {
  readonly id: string;
  readonly objectiveId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly label: string | null;
  readonly title: string | null;
  readonly note: string | null;
  readonly state: WorldDeliverablePrState;
  readonly errorCode?: WorldDeliverablePrErrorCode | null | undefined;
  readonly stale: boolean;
  readonly checkedAt: number | null;
  readonly addedAt: number;
}

export interface WorldDeliverableEvidenceItem {
  readonly id: string;
  readonly evidenceId: string;
  readonly objectiveId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly name: string;
  readonly label: string | null;
  readonly note: string | null;
  readonly mediaType: string;
  readonly isImage: boolean;
  readonly isMarkdown: boolean;
  readonly bytes: number;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly capturedAt: number;
  readonly addedAt: number;
  /** 서버 인증 경로가 반영된 결과물 파일 미리보기 URL. */
  readonly mediaUrl: string;
}

export interface WorldDeliverableArtifactItem {
  readonly id: string;
  readonly objectiveId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly url: string;
  readonly label: string | null;
  readonly note: string | null;
  readonly addedAt: number;
}

export interface WorldOpenFollowupEvidenceItem {
  readonly kind: "file" | "command" | "artifact";
  readonly path: string | null;
  readonly line: number | null;
  readonly text: string | null;
  readonly note: string | null;
}

export interface WorldOpenFollowupItem {
  readonly id: string;
  readonly rev: number;
  readonly objectiveId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string;
  readonly objectiveDone: boolean;
  readonly objectiveAwaitingReview: boolean;
  /** 서버 공개 계약(`followupsJudgeable`) 기준 즉시 1클릭 채택 가능 여부. */
  readonly canAdopt: boolean;
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly title: string;
  readonly summary: string;
  readonly userImpact: string;
  readonly brief: string;
  readonly evidenceCount: number;
  readonly evidence: readonly WorldOpenFollowupEvidenceItem[];
  readonly at: number;
  readonly updatedAt: number;
}

export interface WorldTrophyRetrospective {
  readonly wentWell: readonly { readonly point: string; readonly because: string }[];
  readonly fellShort: readonly { readonly point: string; readonly ifOnly: string }[];
}

export interface WorldTrophyObjectiveItem {
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveId: string;
  readonly title: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly doneAt: number | null;
  readonly activityAt: number;
  readonly archived: boolean;
  readonly done: boolean;
  readonly awaitingReview: boolean;
  readonly progressDone: number;
  readonly progressTotal: number;
  readonly prs: readonly WorldDeliverablePrItem[];
  readonly evidences: readonly WorldDeliverableEvidenceItem[];
  readonly artifacts: readonly WorldDeliverableArtifactItem[];
  readonly openFollowups: readonly WorldOpenFollowupItem[];
  readonly retrospective: WorldTrophyRetrospective | null;
}

export interface WorldTrophyVillageRollup {
  readonly completedCount: number;
  readonly prCount: number;
  readonly mergedPrCount: number;
  readonly openPrCount: number;
  readonly evidenceCount: number;
  readonly openFollowupCount: number;
  readonly hasTrophyContent: boolean;
}

export type WorldFollowupBatchItemState =
  | "creating"
  | "confirming"
  | "created"
  | "failed"
  | "deleted"
  | "abandoned";

export interface WorldFollowupBatchItemSummary {
  readonly candidateId: string;
  readonly title: string;
  readonly summary: string;
  readonly userImpact: string;
  readonly state: WorldFollowupBatchItemState;
  readonly objectiveId: string | null;
  readonly error: string | null;
}

export interface WorldTrophyFollowupBatchGroup {
  readonly objectiveId: string;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId: string;
  readonly theaterLabel: string;
  readonly latestAt: number;
  readonly itemCount: number;
  readonly items: readonly WorldFollowupBatchItemSummary[];
  readonly historyBatchCount: number;
}

export interface WorldTrophyHallData {
  readonly loading: boolean;
  readonly objectives: readonly WorldTrophyObjectiveItem[];
  readonly prs: readonly WorldDeliverablePrItem[];
  readonly evidences: readonly WorldDeliverableEvidenceItem[];
  readonly artifacts: readonly WorldDeliverableArtifactItem[];
  readonly openFollowups: readonly WorldOpenFollowupItem[];
  readonly followupBatchGroups?: readonly WorldTrophyFollowupBatchGroup[] | undefined;
  readonly byCommodoreId: Readonly<Record<string, WorldTrophyVillageRollup>>;
  readonly totalCompletedCount: number;
  readonly totalPrCount: number;
  readonly totalMergedPrCount: number;
  readonly totalEvidenceCount: number;
  readonly totalOpenFollowupCount: number;
}

export interface WorldFollowupAdoptResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly createdObjectiveId?: string | null | undefined;
}

export interface WorldQuestMissionSummary {
  readonly executionMode?: ExecutionMode | undefined;
  readonly id: string;
  readonly objectiveId: string | null;
  readonly title: string;
  readonly commodoreId: string | null;
  readonly commodoreActorId: string | null;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly theaterId?: string | null | undefined;
  readonly theaterLabel?: string | null | undefined;
  readonly status: "review" | "active" | "dormant" | "completed";
  readonly progressDone: number;
  readonly progressTotal: number;
  readonly personWaiting: boolean;
  readonly activityAt: number;
  readonly doneAt: number | null;
  readonly prCount?: number | undefined;
  readonly mergedPrCount?: number | undefined;
  readonly openPrCount?: number | undefined;
  readonly evidenceCount?: number | undefined;
  readonly openFollowupCount?: number | undefined;
}

export interface WorldQuestBoardData {
  readonly asks: readonly WorldQuestAskSummary[];
  readonly pendingApprovalsCount: number;
  readonly pendingApprovals: readonly WorldQuestApprovalSummary[];
  readonly reviewMissions: readonly WorldQuestMissionSummary[];
  readonly activeMissions: readonly WorldQuestMissionSummary[];
  readonly dormantMissions?: readonly WorldQuestMissionSummary[] | undefined;
  readonly completedMissions: readonly WorldQuestMissionSummary[];
  readonly totalUrgentCount: number;
  readonly trophyHall?: WorldTrophyHallData | undefined;
}

export interface WorldActorSpec extends WorldActorAppearance {
  readonly id: string;
  readonly role: MongleRole;
  readonly name: string;
  readonly subtitle: string;
  readonly zoneId: string;
  readonly homeX: number;
  readonly homeZ: number;
  readonly state: MongleState;
  readonly activity: MongleActivity | null;
  readonly workStep?: string | null | undefined;
  /** 사령관 본인이 재시도 대기(`run.phase === "retrying"`) 중인지 여부. */
  readonly isRetrying?: boolean | undefined;
  /** 작업 중(`running`)일 때만 채워지는 1줄 현장 작업 티커 메타. */
  readonly workTicker?: WorldWorkTicker | null | undefined;
  readonly needsAttention: boolean;
  readonly initialSpeech?: string | undefined;
  readonly commodoreId?: string | undefined;
  readonly ownerCommodoreName?: string | undefined;
  readonly objectiveId?: string | undefined;
  readonly rootObjectiveId?: string | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle?: string | undefined;
  readonly missions?: readonly WorldMissionItem[] | undefined;
  readonly modelLabel?: string | undefined;
  readonly modelTitle?: string | undefined;
  readonly theaterLabels?: readonly string[] | undefined;
  readonly askCount?: number | undefined;
  readonly summaryLines: readonly string[];
}

export interface WorldScreenLabel {
  readonly actorId: string;
  readonly name: string;
  readonly role: MongleRole;
  readonly tone: IdentityTone;
  readonly quaker: QuakerMorph | null;
  readonly x: number;
  readonly y: number;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly distance: number;
  readonly speech: string;
  readonly isNearPlayer: boolean;
  readonly isSelected: boolean;
  readonly needsAttention: boolean;
}

export interface WorldPlayerScreenLabel {
  readonly x: number;
  readonly y: number;
  readonly label: string;
  readonly hitX?: number | undefined;
  readonly hitY?: number | undefined;
  readonly hitRadius?: number | undefined;
  readonly starState?: WorldAdmiralStarState | undefined;
  readonly openAsksCount?: number | undefined;
  readonly activeTrick?: WorldAdmiralIdleTrick | null | undefined;
  readonly controlPriorityActive?: boolean | undefined;
}

/** 마을 루틴 풍차 근접 상호작용 반경 및 3D 좌표 계산 단일 소스 (`meadow-scene`·`world-runtime`·`world-stage` 공유). */
export const WORLD_WINDMILL_INTERACT_RADIUS = 3.35;

export function computeVillageWindmillPos(
  village: Pick<WorldVillageSpec, "x" | "z" | "radius" | "gateAngle">,
): { readonly x: number; readonly z: number; readonly angle: number } {
  const angle = village.gateAngle - 0.58;
  const dist = village.radius + 1.55;
  return {
    x: village.x + Math.cos(angle) * dist,
    z: village.z + Math.sin(angle) * dist,
    angle,
  };
}

/** 마을 3D 전과 기념비(`trophy-statue.glb`) 근접 상호작용 반경 및 후보 좌표 계산 단일 소스. */
export const WORLD_TROPHY_STATUE_INTERACT_RADIUS = 3.25;

/**
 * 3D 전과 기념비 좌표가 모든 구역 건물 본체 및 정면 접근/카메라 시야 여유를 확보하는지 검증한다.
 * T5(7+ 구역) 고밀도 마을에서도 온실·이웃 건물 뒤에 가리거나 근접 시 스프링-암이 벽에 밀리지 않도록 보장한다.
 */
export function isVillageTrophyStatueSpotClear(
  village: Pick<WorldVillageSpec, "x" | "z" | "radius" | "gateAngle" | "districts">,
  sx: number,
  sz: number,
): boolean {
  const gateCos = Math.cos(village.gateAngle);
  const gateSin = Math.sin(village.gateAngle);
  const frontNearX = sx + gateCos * 1.65;
  const frontNearZ = sz + gateSin * 1.65;
  const frontCamX = sx + gateCos * 2.95;
  const frontCamZ = sz + gateSin * 2.95;

  for (let i = 0; i < village.districts.length; i += 1) {
    const d = village.districts[i]!;
    if (Math.hypot(sx - d.x, sz - d.z) < d.radius + 1.25) {
      return false;
    }
    if (Math.hypot(frontNearX - d.x, frontNearZ - d.z) < d.radius + 0.95) {
      return false;
    }
    if (Math.hypot(frontCamX - d.x, frontCamZ - d.z) < d.radius + 0.90) {
      return false;
    }
  }
  return true;
}

export function computeVillageTrophyStatueCandidates(
  village: Pick<WorldVillageSpec, "x" | "z" | "radius" | "gateAngle">,
): readonly (readonly [number, number])[] {
  const gateCos = Math.cos(village.gateAngle);
  const gateSin = Math.sin(village.gateAngle);
  const gateDist = village.radius - 0.25;
  const perpX = -gateSin;
  const perpZ = gateCos;

  const toWorld = (fwd: number, lat: number): readonly [number, number] => [
    village.x + gateCos * fwd + perpX * lat,
    village.z + gateSin * fwd + perpZ * lat,
  ];

  // T5 포함 대형 2중 링 마을(radius >= 11m): 내부 건물 링(3.56m)과 정문(12.95m) 사이의 탁 트인 정면 진입 광장 좌·우측
  if (village.radius >= 11.0) {
    return [
      toWorld(gateDist * 0.57, -2.65),
      toWorld(gateDist * 0.57, 2.65),
      toWorld(gateDist * 0.70, -2.55),
      toWorld(gateDist * 0.70, 2.55),
      toWorld(gateDist * 0.48, -2.25),
      toWorld(gateDist * 0.48, 2.25),
    ];
  }

  // 중형 단일 링 마을(2~6구역, radius 8~10.9m): 건물 링과 석문 기둥(gateDist, ±1.95m) 모두와 충분한 여유를 둔 개방 정면 광장
  if (village.radius >= 8.0) {
    const fwdPrimary = gateDist * 0.55;
    const fwdAlt = gateDist * 0.48;
    return [
      toWorld(fwdPrimary, -1.18),
      toWorld(fwdPrimary, 1.18),
      toWorld(fwdAlt, -1.35),
      toWorld(fwdAlt, 1.35),
      toWorld(gateDist * 0.64, -1.75),
      toWorld(gateDist * 0.64, 1.75),
    ];
  }

  // 소형 개척지 마을(0~1구역, radius < 8m): 뒤쪽 단일 건물·중앙 메달리온·화단을 피한 개방 측후방·전방 광장
  return [
    toWorld(-1.50, -3.90),
    toWorld(-1.50, 3.90),
    toWorld(gateDist * 0.56, -1.75),
    toWorld(gateDist * 0.56, 1.75),
    toWorld(-0.85, -2.55),
    toWorld(-0.85, 2.55),
  ];
}

export function computeVillageTrophyStatuePos(
  village: Pick<WorldVillageSpec, "x" | "z" | "radius" | "gateAngle" | "districts">,
): { readonly x: number; readonly z: number } {
  const candidates = computeVillageTrophyStatueCandidates(village);
  for (const [sx, sz] of candidates) {
    if (isVillageTrophyStatueSpotClear(village, sx, sz)) {
      return { x: sx, z: sz };
    }
  }
  for (const [sx, sz] of candidates) {
    const hitsDistrict = village.districts.some(
      (d) => Math.hypot(sx - d.x, sz - d.z) < d.radius * 0.85 + 1.05,
    );
    if (!hitsDistrict) {
      return { x: sx, z: sz };
    }
  }
  const [fx, fz] = candidates[0]!;
  return { x: fx, z: fz };
}

export type WorldRoutineSchedule = RoutineSchedule;

export type WorldRoutineOutcome = "ok" | "error" | "cancelled" | null;

export type WorldRoutineRuntimeState = "running" | "scheduled" | "paused" | "attention";

export interface WorldRoutineTranscriptSignal {
  /** 최근 로드된 기록에서 `routine` 사유가 포함된 `wake` 시각. */
  readonly lastRoutineWakeAt: number | null;
  /** 가장 최근 `wake`에 `routine`이 포함됐고 아직 대응 `result`가 없는 진행 중 턴 여부. */
  readonly activeRoutineTurn: boolean;
  /** 최근 `routine` 턴의 종료 결과. */
  readonly lastRoutineOutcome: WorldRoutineOutcome;
  /** 최근 `routine` 턴 결과 기록 시각. */
  readonly lastRoutineResultAt: number | null;
  /** 최근 `routine` 턴이 오류로 끝난 경우 정규화 오류 코드. */
  readonly lastRoutineError?: string | undefined;
}

export interface WorldRoutineItem {
  readonly id: string;
  readonly commodoreId: string;
  readonly commodoreActorId: string;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly villageId: string;
  readonly name: string;
  readonly task: string;
  readonly schedule: WorldRoutineSchedule;
  readonly enabled: boolean;
  readonly pausedBy?: "person" | undefined;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastRunAt: number | null;
  readonly nextRunAt: number | null;
  readonly timeZone?: string | undefined;
  readonly runtimeState: WorldRoutineRuntimeState;
  readonly lastOutcome: WorldRoutineOutcome;
  readonly lastError?: string | undefined;
  readonly isRunning: boolean;
  readonly needsAttention: boolean;
  readonly isScheduledWithin24h: boolean;
}

export type WorldMemoryBranch = MemoryBranch;
export type WorldMemoryEntry = MemoryEntry;

export interface WorldCommodoreMemoryState {
  readonly entries: readonly WorldMemoryEntry[];
  readonly loaded: boolean;
  readonly failed: boolean;
}

export type WorldMemoryConsolidationStatus =
  | "started"
  | "queued"
  | "already_running"
  | "no_candidates"
  | "unavailable";

export interface WorldMemoryConsolidationResult {
  readonly commodoreId: string;
  readonly status: WorldMemoryConsolidationStatus;
  readonly runId?: string | undefined;
  readonly reason?: string | undefined;
}

export type WorldWarRoomTab = "overview" | "memory";

export interface WorldMemoryConsolidationAuraInput {
  readonly commodoreId: string;
  readonly actorId?: string | null | undefined;
  /** 은은한 청록 반딧불 책갈피 오라 지속 시간(초). 미지정 시 기본 5.5초. */
  readonly durationSec?: number | undefined;
}

export type WorldGraphicsQuality = "auto" | "high" | "eco";

/** 더 월드 상단 HUD · 미니맵 · 보고 화면 확대 단계 (`default` 기본 / `large` 크게). */
export type WorldDisplayScale = "default" | "large";

/** 더 월드 HUD · 미니맵 · 패널 바탕 대비 모드 (`default` 기본 / `high` 높음). */
export type WorldDisplayContrast = "default" | "high";

export interface WorldSnapshot {
  readonly zones: readonly WorldZoneSpec[];
  readonly villages: readonly WorldVillageSpec[];
  readonly actors: readonly WorldActorSpec[];
  readonly routines?: readonly WorldRoutineItem[] | undefined;
  readonly activeCount: number;
  readonly totalPopulation: number;
  readonly attentionCount: number;
}
