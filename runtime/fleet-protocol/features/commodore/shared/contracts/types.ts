import type { ExecutionMode } from "../../../objectives/shared/execution-mode.js";
import type { ComposerToolReference } from "../../../execution/shared/conversation/references.js";
import { AGENT_EFFORTS, type AgentEffort } from "../../../models/shared/models.js";
import type { ExperimentAideSelection } from "../../../settings/shared/experiments.js";
import type { CommodoreAdmiralLine } from "../admiral-exchange.js";
import type { WorldAdmiralHat } from "../avatars.js";
import type {
  WorldDistrictStyleVariant,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
} from "../../../the-world/shared/world-state-contract.js";
import type { ContextSources, ContextRowOrigin, ContextRowOriginKind } from "../../../execution/shared/context-origin.js";

/**
 * 사령관(Commodore) — UUID마다 하나, Console feature가 소유하는 자율 운영 상태의 브라우저 투영.
 *
 * Console 데이터의 `commodore/<UUID>/`에 산다: `state.json` 한 건(자율 운영·설명·
 * Theater 별 모델 좌표)과 `transcript.jsonl`(사령관 기록). 사령관은 자기 「설명」을 전용 도구로만 읽고 시스템
 * 프롬프트나 깨움 턴에는 실리지 않는다 — 그래서 상태의 진실은 이 파일이고, 세션은 매번 여기서 다시 읽는다. 서버 전용 `theaters: [{ path }]` 연결은 이 DTO에 실리지 않는다.
 */

export const COMMODORE_CHANNEL = "commodore";

/** 설명 원문 상한. 사령관 도구가 통째로 돌려주므로 한 턴에 읽히는 크기여야 한다. */
export const MAX_DESCRIPTION = 8_000;
/** 기록 읽기의 한 쪽 상한. */
export const MAX_TRANSCRIPT_PAGE = 500;
/** 기록 본문 조각 상한 — 한 항목의 text 는 이 길이로 잘린다. */
export const MAX_TRANSCRIPT_TEXT = 16_000;
/** 실패 항목의 한 줄 요약 상한 — 민감정보를 가린 요약만 이 길이까지 남는다. */
export const MAX_TRANSCRIPT_DETAIL = 300;
/**
 * 사람의 메시지 한 건이 본문 속에 둘 수 있는 인라인 참조 수(목표·동료 사령관·설치 플러그인·내장 도구·탭).
 * 본문은 참조마다 표식 글자(SDK `CONVERSATION_REFERENCE_MARK`)를 그 자리에 하나씩 싣고, `references` 는 그 순서다 —
 * 라우트가 둘의 짝과 각 대상의 실재·권한 경계를 검증한 뒤에만 기록에 남긴다.
 */
export const MAX_COMMODORE_REFERENCES = 12;
/** 한 메시지가 동시에 멘션할 수 있는 동료 사령관·목표 수 상한(릴레이 폭발 방지). */
export const MAX_COMMODORE_ENTITY_REFERENCES = 3;

/** Theater 별 강도는 Agent SDK 세션이 받는 사다리 전체(low…max)다. */
export const COMMODORE_EFFORTS = AGENT_EFFORTS;

export const MAX_ROUTINES = 20;

export type RoutineSchedule =
  | { kind: "daily"; time: string; days: number[] }
  | { kind: "every"; minutes: number }
  | { kind: "once"; at: number };

export interface RoutineInput {
  name: string;
  task: string;
  schedule: RoutineSchedule;
}

export interface CommodoreRoutine extends RoutineInput {
  id: string;
  enabled: boolean;
  pausedBy?: "person" | undefined;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number | undefined;
}

export type RoutineUpdate = Partial<RoutineInput> & { enabled?: boolean | undefined };

export const MAX_ERRANDS = 20;

/** 「하던 일」 — 사령관이 직접 하다가 이번 답변 안에 끝나지 않은 일. 끝내면 지운다. 상태·기준·담당은 두지 않는다. */
export interface CommodoreErrand {
  id: string;
  title: string;
  /** 다음 할 일. */
  next: string;
  link?: string | undefined;
  /** 처음 적은 턴의 제독 위임. 콘솔이 적고, 모델에는 보이지 않는다. 끝내면 이 위임에 완료를 알린다. */
  admiralDelegationId?: string | undefined;
}

export interface CommodoreDescription {
  text: string;
  /** 본문이 바뀔 때마다 1 씩 오른다. 사령관은 rev 로 "지난번 이후 바뀌었는가" 를 안다. */
  rev: number;
  updatedAt: number;
}

/**
 * 사령관이 사람에게 묻는 질문 — 보드 항목(결정 요청·기준 제안·검토·후속)이 아닌 물음. 목표에 매일 수도, 매이지 않을 수도 있다.
 * 질문·선택지 상한은 지휘관의 결정 요청과 같다. 사람이 답하면 `settled.answers` 로 남고 사령관을 「사람이 답함」으로 깨우며,
 * 사령관은 `asks` 도구로 답을 읽는다(`readAt`). 철회는 사령관만 한다. 끝난 질문은 다시 답할 수 없다.
 */
/** 동시에 서 있는 질문 수 상한. */
export const MAX_OPEN_ASKS = 4;
/** 보관하는 질문 수 — 서 있는 질문을 모두 두고, 끝난 질문은 최근 것부터 이 수까지. */
export const MAX_KEPT_ASKS = 20;
export const MAX_ASK_REASON = 300;

export interface CommodoreAsk {
  readonly admiralDelegationId?: string;
  /** 태스크포스 방 판단 턴에서 발생한 질문이면 그 방의 UUID. */
  readonly taskforceId?: string;
  id: string;
  at: number;
  reason: string;
  /** 이 질문이 가리키는 목표 — 같은 Theater 의 목표. 매이지 않은 질문은 null. */
  objectiveId: string | null;
  /** 사령관이 지목한 미완 선행 임무. 현재 목표 그래프로 확인한 뒤에만 쓴다. */
  blockingMissionId?: string | undefined;
  questions: {
    /** 같은 의미로 판단한 과거 질문. null은 재사용 금지, 생략은 기존 질문의 정확 일치 검사. */
    previousAskId?: string | null | undefined;
    id: string;
    header?: string | undefined;
    text: string;
    options: { id: string; label: string; description?: string | undefined }[];
    multiSelect: boolean;
  }[];
  /** 끝난 질문 — 사람이 답했거나(answered, 답 포함) 사령관이 거뒀다(withdrawn). */
  settled?: {
    at: number;
    by: "human" | "commodore";
    outcome: "answered" | "withdrawn";
    answers?: { questionId: string; selectedOptionIds: string[]; text: string }[] | undefined;
  } | undefined;
  /** 사령관이 `asks` 도구로 답을 읽은 시각 — 읽지 않은 답은 자율 운영이 다시 켜질 때 다시 깨운다. */
  readAt?: number | undefined;
}

export interface CommodoreWorldState {
  /** 더 월드에서 사령관에게 선물한 영속 모자(`null`은 기본 외형; 산타모자는 절대 저장하지 않는다). */
  giftHat?: WorldAdmiralHat | null | undefined;
  /** 사령관 마을 바이옴 테마(`null`은 기본 자동 배정 복귀). */
  villageBiome?: WorldVillageBiome | null | undefined;
  /** 사령관 마을 중앙 랜드마크(`null`은 기본값). */
  villageLandmark?: WorldVillageLandmark | null | undefined;
  /** 사령관 마을 문장 아이콘(`null`은 기본값). */
  villageEmblem?: WorldVillageEmblem | null | undefined;
  /** 소속 Theater 구역별 건축 양식 바리에이션(`theaterId -> 0 | 1 | 2`). */
  districtStyle?: Record<string, WorldDistrictStyleVariant> | undefined;
  /** 소속 Theater 구역별 제독 메모(`theaterId -> note`). */
  districtNote?: Record<string, string> | undefined;
  /** 마을 자리 번호. 호스트가 한 번 정하면 다른 사령관이 늘거나 줄어도 바뀌지 않는다. */
  villageSeat?: number | undefined;
}

export interface CommodoreState {
  /** 사람이 지정한 사령관 이름. Theater 연결과는 독립된 UUID의 속성이다. */
  alias?: string | undefined;
  description: CommodoreDescription;
  /** Theater 별 모델·강도. 없으면 실험 기능 행의 기본 좌표. 다음 턴부터 적용된다. */
  model?: string | undefined;
  effort?: AgentEffort | undefined;
  /** 사람이 사령관 모델 선택기에서 고른 속도(일반·Fast·Ultrafast). Fast 지원 모델에만 둔다. 없으면 Model catalog 설정을 따른다. */
  speed?: "standard" | "fast" | "ultrafast" | undefined;
  /** 옛 저장값 — Fast 불리언. 읽을 때만 보존하고 `speed`가 정본이다. */
  fast?: boolean | undefined;
  /**
   * 사람이 정한, 사령관이 만드는 목표(직접 추가·후속 선택)의 지휘관 모델·강도. 없으면 라우팅이다(사령관이 넘긴 모델이 없으면 Model catalog가 고른다). 강도는 모델 행의 사다리에서
   * 고르므로 낱말만 검사한다(보드의 지휘관 프리셋과 같은 경계).
   */
  commanderModel?: string | undefined;
  commanderEffort?: string | undefined;
  /** 그 지휘관 모델의 속도(일반·Fast·Ultrafast) — 사령관이 지휘관 모델을 생략해 이 설정을 쓸 때만 실행에 실린다. 속도 지원 모델에만 둔다. */
  commanderSpeed?: "standard" | "fast" | "ultrafast" | undefined;
  /** 옛 저장값 — 지휘관 모델의 Fast 불리언. 읽을 때만 보존하고 `commanderSpeed`가 정본이다. */
  commanderFast?: boolean | undefined;
  routines?: CommodoreRoutine[] | undefined;
  /** 사람이 지운 루틴은 깨우지 않고 다음 성공한 턴에 알린다. */
  routineNotices?: { id: string; name: string }[] | undefined;
  errands?: CommodoreErrand[] | undefined;
  /** 하던 일이 남은 채 사람이 턴을 멈췄다. 다음 턴이 설 때까지 재기동이 하던 일로 깨우지 않는다. */
  errandsHeld?: true | undefined;
  /** Clear가 지운 마지막 seq. 파일 삭제와 재시작·재연결 사이에도 옛 기록을 되살리지 않는 영속 경계. */
  transcriptClearedThrough?: number | undefined;
  /** Clear가 지운 시각(epoch ms). 보드 자문 기록에서 비우기 전 자문 줄만 사령관 대화 화면에서 숨기는 영속 경계. */
  transcriptClearedAt?: number | undefined;
  /** 사람이 이 Theater 를 보는 언어 — 서랍의 요청이 남긴다. 사령관 기록의 언어이고, 없으면 목표의 언어·영어 순이다. */
  language?: "en" | "ko" | undefined;
  /** 사람에게 묻는 질문 — 서 있는 것과 최근에 끝난 것. */
  asks?: CommodoreAsk[] | undefined;
  /** 누적 운영 셈 — 세션 번호(교대·재시작마다 1 씩), 누적 비용, 보드에 쓴 행위 수. 감독자가 올린다. */
  run?: {
    session: number;
    costUsd: number;
    actions: number;
  } | undefined;
  /** 더 월드 공유 외형 상태(선물 모자 등). 기존 `commodoreEntitySchema` 호환을 유지하는 선택 필드다. */
  world?: CommodoreWorldState | undefined;
}

export type CommodoreRunTotals = NonNullable<CommodoreState["run"]>;

export const EMPTY_RUN_TOTALS: CommodoreRunTotals = Object.freeze({ session: 0, costUsd: 0, actions: 0 });

/**
 * 감독자가 말하는 지금 상태 — 저장되지 않는다. `off` 는 실험 기능이나 자율 운영이 꺼진 것, `idle` 은 다음 깨움을 기다리는 것,
 * `turn` 은 사령관이 일하는 중, `retrying` 은 턴 오류 뒤 재시도 대기(`reason`·`retryAt`), `error` 는 재시도로도 못 푼 상태.
 */
/**
 * 사령관 압축 지점의 상한(토큰). 창이 이 이하인 모델은 지점을 덮지 않고(`null`) 그 모델의 기본 압축 정책을 따르고,
 * 창이 이보다 큰 모델은 상한에서 압축한다(524,288 창 → 500k). 비율로 앞당기지 않는다.
 */
export const COMMODORE_COMPACT_MAX = 500_000;

/** 사령관 세션의 문맥 창 내역 — 지휘관·구성원 원장의 문맥 표시와 같은 모양이다. */
export interface CommodoreContextDetail extends ContextSources {
  /** 내역과 짝이 맞는 쓰인 몫의 합. 예약분과 남은 자리는 들어가지 않는다. */
  readonly total: number;
  readonly max: number;
  readonly reserved?: number;
  readonly slices: readonly { readonly name: string; readonly tokens: number }[];
  readonly memoryFiles: readonly { readonly name: string; readonly tokens: number }[];
  readonly mcpTools: readonly { readonly name: string; readonly tokens: number; readonly server?: string; readonly origin?: ContextRowOrigin; readonly originKind?: ContextRowOriginKind; readonly groupLabel?: string }[];
  /** 모델에게 알려 둔 스킬 목록의 몫. 옛 상태에는 없다. */
  readonly skills?: readonly { readonly name: string; readonly tokens: number; readonly source?: string; readonly plugin?: string; readonly origin?: ContextRowOrigin; readonly originKind?: ContextRowOriginKind; readonly groupLabel?: string }[];
}

/** 모델 창(토큰)에서 압축 지점(토큰)을 낸다. 상한 이하의 창은 덮지 않는다(`null`). */
export function commodoreCompactAt(contextWindow: number): number | null {
  if (contextWindow <= COMMODORE_COMPACT_MAX) return null;
  return COMMODORE_COMPACT_MAX;
}

/**
 * 사령관 턴 안에서 지금 하는 일의 계열 — 실행 기능의 `AgentWorkStep`과 같은 값이다. 호스트가 지휘관과 같은 표로
 * 도구·글자 흐름에서 정해 `run.step`에 싣고, 턴이 끝나면 지운다. 기록을 열지 않는 표면(사이드바 머리 표식)도 이 값으로 연기한다.
 */
export type CommodoreRunStep = "think" | "read" | "edit" | "run" | "fetch" | "delegate" | "text" | "compact";

/** 사령관 턴의 기원 — 사람 입력(`human`), 감시자/보드 깨움(`wake`), 둘이 묶이거나 중도 steer로 섞인 턴(`mixed`). */
export type CommodoreTurnSource = "human" | "wake" | "mixed";

/** 사령관이 위임 턴에서 명시한 결과. 연결된 목표의 실제 완료 여부는 보드에서 확인한다. */
export interface CommodoreDelegationReport {
  readonly status: "completed" | "working" | "blocked" | "failed";
  readonly summary: string;
  readonly objectiveIds?: readonly string[];
}

/** 질문 하나를 푸는 동안 남기는 도구 이름 수. */
export const MAX_ADMIRAL_QUERY_TRAIL = 40;

/** 턴 기원·목표 패널 귀속 선택 메타 — 옛 JSONL에는 없으며, 새 턴의 wake·wake-scope·text·thinking·tool·result·ask와 라이브 사건에 실린다. */
export interface CommodoreTranscriptTurnMeta {
  readonly admiralDelegationId?: string;
  readonly taskforceId?: string;
  readonly turnId?: string;
  readonly source?: CommodoreTurnSource;
  readonly threadObjectiveId?: string;
}

/** 도는 턴의 라이브 귀속 메타 — 스트리밍 중 메인 채팅과 목표 패널 배치를 깜빡임 없이 확정한다. 턴이 아니면 없다. */
export interface CommodoreRunTurn {
  readonly turnId: string;
  readonly source: CommodoreTurnSource;
  readonly threadObjectiveId?: string;
  readonly objectiveIds?: readonly string[];
}

export interface CommodoreRunStatus {
  readonly phase: "off" | "idle" | "turn" | "retrying" | "error";
  readonly reason?: string;
  /** 도는 턴 안에서 지금 하는 일의 계열 — 지휘관 세션 스냅샷의 `step`과 같은 표·같은 의미다. 턴이 아니면 없다. */
  readonly step?: CommodoreRunStep;
  /** 도는 턴의 기원·목표 패널 귀속 메타. 턴이 아니면 없다. */
  readonly turn?: CommodoreRunTurn;
  /** 다음 깨움(루틴 또는 재시도)의 예정 시각(ms). */
  readonly nextWakeAt?: number;
  /** 감독자가 계산한 지역 시간대와 루틴별 다음 실행. 원격 화면은 자기 시간대로 다시 계산하지 않는다. */
  readonly routineTimeZone?: string;
  readonly routineNextRuns?: Readonly<Record<string, number>>;
  /** 감독자가 지금 정체로 보는 목표 id — 지휘관이 임무를 남긴 채 오래 쉰다. 목표가 다시 움직이면 빠진다. */
  readonly stalled?: readonly string[];
  /**
   * 마지막 턴이 끝났을 때의 대화 크기(마지막 호출의 입력 토큰), 그 세션의 창, 대화를 요약할 지점(토큰) — 셋은 같은 단위다. 한 턴도 끝나기 전에는 없다.
   * 카탈로그 모델(비-Claude)은 호스트가 알려 준 실제 공급자 단위의 창과 실제 압축 지점이고, 호스트도 지점을 모르면 `compactAt` 이 없다.
   */
  readonly context?: {
    readonly window: number;
    readonly inputTokens: number;
    readonly compactAt?: number;
    /** 마지막 턴이 끝난 뒤 세션에서 얻은 범주별 내역. 얻지 못한 세션(카탈로그 모델 등)에는 없고, 그때 화면은 위 세 값만 그린다. */
    readonly detail?: CommodoreContextDetail;
  };
  /** 지금 열린 세션이 실제로 도는 모델·강도(로스터 폴백까지 푼 좌표). 설정을 바꿔도 다음 교대 전까지는 이 값이다. 열린 세션이 없으면 없다. */
  readonly session?: { readonly model: string; readonly effort?: string };
  /**
   * 재시도를 기다리는 실패 메시지 — 있으면 화면이 「실패한 메시지 건너뛰기」를 함께 보인다.
   * `seq`는 기록의 그 `message` 줄이고 `code`는 그 턴의 정규화 사유다.
   */
  readonly failedMessage?: { readonly seq: number; readonly code: string };
  readonly totals: CommodoreRunTotals;
}

export const EMPTY_COMMODORE_STATE: CommodoreState = Object.freeze({
  description: Object.freeze({ text: "", rev: 0, updatedAt: 0 }),
}) as CommodoreState;

/** Theater 별 좌표 — null 은 실험 기능 기본값으로 되돌린다는 뜻이다. */
export interface CommodoreCoordinates {
  readonly model: string;
  readonly effort: AgentEffort;
  readonly speed?: "standard" | "fast" | "ultrafast";
}

/** 턴 안 실제 보드 처리 결과로 응답 상단 관련목표 줄에 붙는 수행 동작 목록. */
export const COMMODORE_REPORT_OBJECTIVE_STATES = [
  "added",
  "planning",
  "started",
  "steer",
  "stop",
  "compact",
  "extend",
  "hand_off",
  "criteria_approve",
  "criteria_reject",
  "complete",
  "reopen",
  "hand_to_person",
  "followup_retry",
  "followup_abandon",
  "followup_discard",
  "consult_answer",
  "decision_update",
  "edit",
  "archive",
  "restore",
  "merge",
] as const;

/** 턴 안 실제 보드 처리 결과로 응답에 붙은 목표의 수행 동작(없으면 단순 언급). */
export type CommodoreReportObjectiveState = (typeof COMMODORE_REPORT_OBJECTIVE_STATES)[number];

export interface CommodoreReportObjective {
  readonly id: string;
  readonly title: string;
  readonly state?: CommodoreReportObjectiveState;
}

/** 감시자 보고·보드 처리 결과로 한 글에 연결된 목표. 같은 글의 델타와 확정 줄은 식별자·제목·상태·순서를 공유한다. */
export interface CommodoreReport {
  readonly blockId: string;
  readonly objectives: readonly CommodoreReportObjective[];
}

/**
 * 사령관 기록 한 줄. 세션의 onEvent 를 플러그인이 정제해 쌓는다 — 프로바이더 세션 id·원시 경로는 들어오지 않는다.
 * `seq` 는 Theater 안에서 단조 증가하고, 페이지 커서다.
 */
export type CommodoreTranscriptEntry =
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "wake"; readonly reasons: readonly string[] }
  /**
   * 바로 앞 wake 줄의 보드 범위 — 그 턴을 깨운 목표(woke).
   * `codes` 는 wake 토큰의 코드 낱말이다. 잘린 수는 `wokeMore`. wake 줄은 그대로 두고 따로 남긴다 —
   * 이 낱말을 모르는 옛 판은 이 줄만 깨진 줄처럼 건너뛰고 wake 줄은 읽는다.
   * `held`·`heldMore`와 항목의 `operator` 는 운영 구분을 두던 옛 기록에만 있다 — 새 기록은 싣지 않고,
   * 읽기와 압축은 옛 줄을 그대로 살린다(기능 제거와 과거 기록 읽기 보존은 별개다).
   */
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "wake-scope"; readonly woke: readonly CommodoreScopeItem[]; readonly wokeMore?: number; readonly held?: readonly CommodoreScopeItem[]; readonly heldMore?: number }
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "text"; readonly text: string; readonly report?: CommodoreReport }
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "thinking"; readonly text: string }
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "read-media"; readonly id: string; readonly recording?: true }
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "tool"; readonly name: string; readonly summary?: string; readonly ok?: boolean; readonly action?: string; readonly objectiveId?: string; readonly title?: string; readonly archived?: readonly { readonly id: string; readonly title: string }[]; readonly restored?: readonly { readonly id: string; readonly title: string }[]; readonly deletedCount?: number; readonly commodoreId?: string; readonly alias?: string; readonly error?: string }
  /** `error`는 정규화된 실패 코드이고, `detail`은 원문을 가려 한 줄로 접은 요약이다. 옛 기록에는 `detail`이 없다. */
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "result"; readonly delegationReport?: CommodoreDelegationReport; readonly outcome: "ok" | "error" | "cancelled"; readonly costUsd?: number; readonly inputTokens?: number; readonly outputTokens?: number; readonly error?: string; readonly detail?: string }
  /** `resumed`는 이전 버전 기록 읽기 호환용이다. 새 세션은 이 사건을 기록하지 않는다. */
  /** 열린 세션(`stopped` 가 아닌 줄)에는 그 세션이 실제로 도는 모델·강도가 실린다 — 설정값이 아니라 로스터 폴백까지 푼 좌표다. */
  | CommodoreTranscriptBase & { readonly kind: "session"; readonly event: "opened" | "resumed" | "replaced" | "restarted" | "stopped"; readonly reason?: string; readonly model?: string; readonly effort?: string }
  /** 세션이 대화를 요약해 같은 세션으로 이어 갔다 — 압축 전후의 문맥 토큰(실행기가 말한 그대로). */
  | CommodoreTranscriptBase & { readonly kind: "compacted"; readonly trigger: "auto" | "manual"; readonly preTokens: number; readonly postTokens?: number }
  | CommodoreTranscriptBase & { readonly kind: "message"; readonly admiralDelegationId?: string; readonly text: string; readonly messageId?: string; readonly attachments?: readonly { readonly id: string; readonly preview?: true }[]; readonly imageBytes?: number; readonly objective?: { readonly id: string; readonly title: string }; readonly threadObjectiveId?: string; readonly references?: readonly CommodoreMessageReference[] }
  | CommodoreTranscriptBase & { readonly kind: "sent"; readonly messageId: string; readonly to: CommodorePeer; readonly text: string; readonly replyTo?: string; readonly ok: boolean; readonly error?: string; readonly attachments?: readonly { readonly id: string; readonly preview?: true }[]; readonly imageBytes?: number }
  | CommodoreTranscriptBase & { readonly kind: "received"; readonly messageId: string; readonly from: CommodorePeer; readonly text: string; readonly replyTo?: string; readonly attachments?: readonly { readonly id: string; readonly preview?: true }[]; readonly imageBytes?: number }
  /** 받은 사령관 연락을 성공한 턴이 처리했다. 재시작 때 이 줄이 없는 연락만 다시 싣는다. */
  | CommodoreTranscriptBase & { readonly kind: "received-read"; readonly seqs: readonly number[] }
  /**
   * 다시 보내도 성공할 수 없거나 새 세션에서도 같은 배치가 실패한 사람의 메시지를 큐에서 격리했다 — 그 `message` 줄 seq와 사유.
   * 사람 말풍선은 지우지 않고 화면이 「전달되지 않음 · 처리 불가」를 단다. 이 낱말을 모르는 옛 판은 깨진 줄처럼 건너뛴다.
   */
  | CommodoreTranscriptBase & { readonly kind: "skipped"; readonly seqs: readonly number[]; readonly code: string; readonly detail?: string }
  /** 하던 일을 끝내 그 일을 맡긴 위임이 끝났다. 어느 턴에서든 적히므로 턴의 결말(`result`)과 섞지 않는다. */
  | CommodoreTranscriptBase & { readonly kind: "delegation-report"; readonly admiralDelegationId: string; readonly delegationReport: CommodoreDelegationReport }
  /**
   * 한 턴에서 마지막 보고(`result.delegationReport`)보다 앞서 한 보고. 제독은 마지막만 읽고 대화에는 모두 남는다.
   * 결말 줄에 새 칸을 더하면 이전 판이 결말째 건너뛰어 끝난 위임을 잃으므로 따로 적는다.
   */
  | CommodoreTranscriptBase & { readonly kind: "delegation-progress"; readonly admiralDelegationId: string; readonly summary: string }
  /** 제독이 읽기만으로 답하라고 물었다. 1:1 대화의 말이 아니라서 `message`로 적지 않는다. 작전 입안 중의 말은 남기지 않는다. */
  | CommodoreTranscriptBase & { readonly kind: "admiral-question"; readonly queryId: string; readonly text: string }
  /** 그 질문의 결말. 답했으면 `text`, 답하지 못했으면 `error`다. */
  | CommodoreTranscriptBase & { readonly kind: "admiral-answer"; readonly queryId: string; readonly text?: string; readonly error?: string; readonly tools?: readonly string[] }
  /** 사람의 멘션을 처리한 턴의 결과. 빈 목록은 그 턴에서 모두 전했다는 뜻이다. */
  | CommodoreTranscriptBase & { readonly kind: "mention-result"; readonly messageSeq: number; readonly unrelayed: readonly CommodorePeer[] }
  /** 자율 운영이 꺼질 때 아직 턴에 싣지 못한 사람의 메시지 — 기록의 그 `message` 줄 seq. 서랍이 그 메시지에 「전달되지 않음」을 단다. */
  | CommodoreTranscriptBase & { readonly kind: "undelivered"; readonly seqs: readonly number[] }
  /** 도는 턴이 사람의 메시지를 집어갔다 — 그 `message` 줄 seq. 그 말은 이 턴 안에서 읽혔다(채팅의 턴 중 주입과 같다). */
  | CommodoreTranscriptBase & { readonly kind: "delivered"; readonly seqs: readonly number[] }
  /** 「전달되지 않음」이었던 메시지를 다시 대기열에 실었다 — 자율 운영이 다시 서면 다음 턴이 읽는다. */
  | CommodoreTranscriptBase & { readonly kind: "requeued"; readonly seqs: readonly number[] }
  /**
   * 끌 때 아직 턴이 듣지 못한 보드 깨움 — 대기하던 이유와 끊긴 턴의 이유. 다음 기동은 이 줄이 가리킨 목표만 다시 깨운다
   * (`objectiveIds`, 목표를 가리키지 않는 이유가 섞였으면 `all`). 재기동 자체는 깨움이 아니다.
   */
  | CommodoreTranscriptBase & { readonly kind: "unheard"; readonly codes: readonly string[]; readonly objectiveIds?: readonly string[]; readonly all?: true }
  /** 재시도 예약 — `detail`은 실패한 턴의 원문 요약(가림)이다. 옛 기록에는 `detail`이 없다. */
  | CommodoreTranscriptBase & { readonly kind: "error"; readonly admiralDelegationId?: string; readonly code: string; readonly retryAt?: number; readonly detail?: string }
  /** 사령관이 사람에게 물었다 — 질문·선택지 이름·사유·가리킨 목표. 답은 `ask-answered` 줄이 잇는다. */
  | CommodoreTranscriptBase & CommodoreTranscriptTurnMeta & { readonly kind: "ask"; readonly askId: string; readonly reason: string; readonly questions: readonly CommodoreAskLine[]; readonly objective?: { readonly id: string; readonly title: string } }
  /** 사람이 답했다 — 질문마다 고른 선택지 이름과 직접 쓴 말. */
  | CommodoreTranscriptBase & { readonly admiralDelegationId?: string; readonly kind: "ask-answered"; readonly askId: string; readonly answers: readonly { readonly question: string; readonly selected: readonly string[]; readonly text: string }[] };

/** 기록의 질문 한 줄 — 선택지는 이름만. */
export interface CommodoreAskLine {
  readonly text: string;
  readonly options: readonly string[];
  readonly multiSelect: boolean;
}

/** 깨움 범위의 목표 한 줄 — id와 이 목표에 해당한 깨움 코드. `operator` 는 옛 기록에만 있다. */
export interface CommodoreScopeItem {
  readonly id: string;
  /** 운영 구분을 두던 시절의 판정 — 새 기록은 싣지 않고 옛 줄 읽기·압축 보존용이다. */
  readonly operator?: "commodore" | "human";
  readonly codes: readonly string[];
}
/** 깨움 범위 한 쪽에 싣는 목표 수 상한 — 넘는 수는 세기만 한다. */
export const MAX_SCOPE_ITEMS = 64;

export interface CommodoreTranscriptBase {
  readonly seq: number;
  readonly at: number;
}

/** 쌓을 때 넘기는 모양 — seq·at 는 저장소가 찍는다. */
export type CommodoreTranscriptInput = CommodoreTranscriptEntry extends infer E ? E extends CommodoreTranscriptBase ? Omit<E, "seq" | "at"> : never : never;

export interface CommodorePeer { readonly id: string; readonly alias: string }
/** 문자열은 수신 사령관 소유 목표에만 쓴다. 동료 지휘관은 소유자를 함께 지정한다. */
export type CommodoreMessageReferenceInput =
  | string
  | { readonly kind: "commodore" | "taskforce" | "plugin"; readonly id: string }
  /** 제독의 작전. 제독만 받는다. */
  | { readonly kind: "operation"; readonly id: string }
  | { readonly kind: "peerObjective"; readonly id: string; readonly commodoreId: string }
  | Extract<ComposerToolReference, { kind: "tool" }>
  | (Extract<ComposerToolReference, { kind: "tab" }> & { readonly sourceDocumentId?: string });

/** `"file"` 과 상대 경로는 저장 기록 읽기·표시 호환 전용이다. */
export type CommodoreMessageReference = (
  | { readonly id: string; readonly kind?: "commodore" | "taskforce" | "plugin" | "file"; readonly path?: string }
  | { readonly kind: "peerObjective"; readonly id: string; readonly commodoreId: string }
  | { readonly kind: "operation"; readonly id: string; readonly emoji: string }
  | ComposerToolReference
) & { readonly title: string };
export type CommodoreMessageReferenceKind = NonNullable<CommodoreMessageReference["kind"]>;

/**
 * 저장하지 않는 라이브 사건 — 턴 중 글자 흐름과 진행 중 도구 이름. 기록 줄이 정정 앵커라 놓쳐도 화면은 다음 확정 줄로 수렴한다.
 * 도구는 이름만 싣는다(입력은 기록과 같이 싣지 않는다). 사고 내용은 싣지 않는다.
 */
export type CommodoreLiveEvent =
  | CommodoreTranscriptTurnMeta & { readonly kind: "text-delta"; readonly text: string; readonly report?: CommodoreReport }
  | CommodoreTranscriptTurnMeta & { readonly kind: "tool-start"; readonly name: string };

/**
 * 제독 위임 턴의 줄·라이브 사건인가 — 위임 요청(`message`)과 그 턴의 깨움·글·생각·도구·결과·라이브.
 * 원장에는 그대로 남아 제독의 읽기·추적·답 폴백이 쓰고, 사람의 1:1 기록(기록 읽기·실시간 사건·미리보기·미읽음)에는 싣지 않는다.
 * 사령관 대화에는 `CommodoreAdmiralLine`으로 접어 따로 보낸다.
 * 위임의 질문과 답도 원래 작전에서만 보여 준다.
 */
export function isAdmiralDelegationEntry(entry: CommodoreTranscriptEntry | CommodoreLiveEvent): boolean {
  return "admiralDelegationId" in entry && typeof entry.admiralDelegationId === "string" && entry.admiralDelegationId.trim() !== "";
}

/** 브라우저·감독자 양쪽으로 나가는 사건 — `commodore` 채널. */
export type CommodoreEvent =
  /** rename으로 삭제가 확정됐다. 목표 제거 사건보다 먼저 수신자를 비우며, 완료·목록 정리는 removed가 알린다. */
  | { readonly op: "removing"; readonly commodoreId: string; readonly theaterIds: readonly string[] }
  | { readonly op: "removed"; readonly commodoreId: string; readonly theaterIds: readonly string[] }
  | { readonly op: "live"; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly live: CommodoreLiveEvent }
  | { readonly op: "state"; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly state: CommodoreState; readonly change: CommodoreStateChange }
  /** `droppedDelegationId`는 `skipped` 줄이 가리킨 말이 제독의 위임일 때 그 id다. 기록에는 적지 않는다. */
  | { readonly op: "transcript"; readonly droppedDelegationId?: string; readonly clientSendId?: string; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly entry: CommodoreTranscriptEntry }
  /** 제독과 주고받은 줄 — 화면에만 간다. 사람의 기록 사건(`transcript`)과 섞지 않는다. */
  | { readonly op: "admiral"; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly line: CommodoreAdmiralLine }
  | { readonly op: "run"; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly run: CommodoreRunStatus }
  /** fleet-memory 항목 하나가 바뀌었다 — 화면은 그 Theater 의 목록을 다시 읽는다. */
  | { readonly op: "memory"; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly change: "save" | "update" | "verify" | "delete"; readonly ref: string }
  /**
   * 전역 설치 목록이 바뀌었다 — 사령관마다 한 건씩 난다. 사령관 `state`는 그대로다. 하단 알약과 플러그인 팔레트는
   * 전역 목록 읽기(`commodore/plugins/global/list`)를 다시 읽는다. 사령관이 없어 바뀐 목록을 받을 곳이 없으면
   * 사건 없이 지나간다(목록 읽기가 진실이다).
   */
  | { readonly op: "global-plugins"; readonly commodoreId: string; readonly theaterIds: readonly string[]; readonly plugins: readonly string[] };

export type CommodoreStateChange = "order" | "created" | "theaters" | "alias" | "description" | "coordinates" | "commander" | "routines" | "errands" | "language" | "run" | "clear" | "asks" | "world";

export interface CommodoreStateView {
  /** 보드 어댑터의 실행 가능 여부. */
  readonly boardReady: boolean;
  readonly commodoreId: string;
  readonly theaterIds: readonly string[];
  readonly state: CommodoreState;
  /** 실험 기능 「자율 운영」. 꺼져 있으면 Theater 머리의 사령관 글리프·서랍이 서지 않는다. */
  readonly enabled: boolean;
  /** 실험 기능 행의 모델·강도 — Theater 별 값이 없을 때의 좌표. */
  readonly defaults: ExperimentAideSelection;
  /** 실험 기능이 켜지고 보드가 준비됐다. */
  readonly active: boolean;
  /** 감독자가 말하는 지금 — 감독자가 없는 호스트에서는 `off`/`idle` 과 저장된 누적 셈뿐이다. */
  readonly run: CommodoreRunStatus;
  /**
   * 사람에게 묻는 질문의 보조 — 서 있는 질문 수와, 질문이 가리키는 목표의 제목(보드에서 사라졌으면 null).
   * 질문·답 본문은 `state.asks` 다(물은 순서, settled 가 없으면 서 있다).
   */
  readonly asks: { readonly open: number; readonly objectives: Readonly<Record<string, { readonly title: string; readonly executionMode?: ExecutionMode } | null>> };
}
