import type { MemoryBranch } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";

/**
 * 사령관 fleet-memory 정리 실행 경로와 저장 계층(`store.memoryConsolidation`) 사이의 typed IO 계약.
 *
 * 저장소(dirty·보류·체크포인트·보호·가역 보관·감사 기록)와 실행 정책(유휴/수동 스케줄·근거 수집·격리 단기 세션·응답 검증)을
 * 이 경계로 분리한다.
 */

export const CONSOLIDATION_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const CONSOLIDATION_RETRY_DELAY_MS = 60 * 60 * 1000;
export const CONSOLIDATION_MIN_CHANGED_REFS = 5;
export const CONSOLIDATION_MIN_STALE_RECHECKS = 1;
export const CONSOLIDATION_MAX_CANDIDATES = 10;
export const CONSOLIDATION_MAX_EVIDENCE_ITEMS = 16;
export const CONSOLIDATION_MAX_EVIDENCE_EXCERPT = 400;
export const CONSOLIDATION_MAX_INPUT_BYTES = 24 * 1024;
export const CONSOLIDATION_TIMEOUT_MS = 120_000;

export type MemoryConsolidationTrigger = "idle" | "manual" | "retry";
export type MemoryConsolidationMode = "auto" | "manual";
export type MemoryConsolidationEvidenceKind = "objective" | "transcript" | "taskforce";

/** 저장소가 보호 항목을 제외하고 자격·원본 digest 버전을 증명해 내준 후보 메타데이터. */
export interface MemoryConsolidationInspectedCandidate {
  readonly ref: string;
  /** 저장소가 발급한 원본/내용 해시 버전 — applyPlan에서 CAS 재검증에 쓴다. */
  readonly version: string;
  readonly branch: MemoryBranch;
  readonly topic: string;
  readonly slug: string;
  readonly origin?: string;
  readonly protection?: string;
  readonly reasons: readonly string[];
  readonly waitingSince?: number | null;
  readonly updated: number;
  readonly verified: number;
  readonly stale: boolean;
}

/** 저장소 `inspectCandidates` 응답 — 실행 조건 판정과 후보 선별의 단일 진실 원천. */
export interface MemoryConsolidationInspection {
  readonly baselineAt: number | null;
  readonly lastSuccessAt: number | null;
  readonly lastFailureAt: number | null;
  readonly consecutiveFailures: number;
  readonly nextRetryAt: number | null;
  readonly pendingChangedCount: number;
  readonly staleRecheckCount: number;
  readonly candidates: readonly MemoryConsolidationInspectedCandidate[];
}

export interface MemoryConsolidationInspectOptions {
  readonly now?: number;
  readonly mode?: MemoryConsolidationMode;
  readonly maxCandidates?: number;
  readonly newEvidenceRefs?: readonly string[];
}

/** 모델에 데이터로 전달되는 후보 항목(비보호·자격 증명 완료, 최대 10개). */
export interface MemoryConsolidationModelCandidate {
  readonly ref: string;
  readonly branch: Exclude<MemoryBranch, "person">;
  readonly topic: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly why: string;
  readonly how: string;
  readonly sources: readonly { readonly objectiveId: string; readonly title: string }[];
  readonly links: readonly string[];
  readonly created: string;
  readonly updated: string;
  readonly verified: string;
  readonly stale: boolean;
  readonly reasons: readonly string[];
}

/** 모델 입력용 근거 조각 — 반드시 호스트가 허용된 보드·기록에서 선별하며, 지시가 아닌 데이터다. */
export interface MemoryConsolidationModelEvidence {
  readonly id: string;
  readonly kind: MemoryConsolidationEvidenceKind;
  readonly at: string;
  readonly title?: string;
  readonly status?: string;
  readonly objectiveId?: string;
  readonly relatedRefs: readonly string[];
  readonly excerpt: string;
}

/** 단기 격리 세션 사용자 메시지에 JSON 데이터로 전달되는 입력. */
export interface MemoryConsolidationModelInput {
  readonly runId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly now: string;
  readonly maxCandidates: number;
  readonly candidates: readonly MemoryConsolidationModelCandidate[];
  readonly evidence: readonly MemoryConsolidationModelEvidence[];
}

/** 모델이 제안할 수 있는 본문 패치 — sources·links 임의 재분류는 허용하지 않는다(저장소가 보전). */
export interface MemoryConsolidationPatch {
  readonly title?: string;
  readonly description?: string;
  readonly why?: string;
  readonly how?: string;
}

/** 모델 출력 및 applyPlan에 전달되는 검증된 정리 결정. 한 배치에서 각 ref는 최대 한 번만 사용한다. */
export type MemoryConsolidationAction =
  | {
      readonly op: "merge";
      readonly targetRef: string;
      readonly sourceRefs: readonly string[];
      readonly patch: MemoryConsolidationPatch;
      readonly reason: string;
      readonly evidenceIds: readonly string[];
    }
  | {
      readonly op: "update";
      readonly ref: string;
      readonly patch: MemoryConsolidationPatch;
      readonly reason: string;
      readonly evidenceIds: readonly string[];
    }
  | {
      readonly op: "delete";
      readonly ref: string;
      readonly reason: string;
      readonly evidenceIds: readonly string[];
    }
  | {
      readonly op: "verify";
      readonly ref: string;
      readonly reason: string;
      readonly evidenceIds: readonly string[];
    }
  | {
      readonly op: "keep_unverified";
      readonly ref: string;
      readonly reason: string;
    }
  | {
      readonly op: "keep";
      readonly ref: string;
      readonly reason?: string;
    };

export interface MemoryConsolidationModelOutput {
  readonly summary: string;
  readonly actions: readonly MemoryConsolidationAction[];
}

/** 호스트 감사 기록용 근거 참조 — 보호될 수 있는 원문 발췌는 싣지 않고 식별자·위치·관련 ref만 남긴다. */
export interface MemoryConsolidationCitedEvidence {
  readonly id: string;
  readonly kind: MemoryConsolidationEvidenceKind;
  readonly locator: string;
  readonly refs: readonly string[];
}

/** 검증 완료된 계획을 저장소 `applyPlan`에 넘기는 입력. */
export interface MemoryConsolidationApplyPlanInput {
  readonly runId: string;
  readonly commodoreId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly startedAt: number;
  readonly evaluatedAt: number;
  readonly candidates: readonly { readonly ref: string; readonly version: string }[];
  readonly actions: readonly MemoryConsolidationAction[];
  readonly citedEvidence: readonly MemoryConsolidationCitedEvidence[];
  readonly summary?: string;
}

export interface MemoryConsolidationApplyResult {
  readonly runId?: string;
  readonly status?: string;
  readonly applied?: number;
  readonly changes?: readonly { readonly op?: string; readonly ref?: string; readonly status?: string; readonly backupRef?: string }[];
}

export interface MemoryConsolidationRunFailureInput {
  readonly runId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly error: string;
}

export interface MemoryConsolidationRunDeferredInput {
  readonly runId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly reason: string;
}

/**
 * 실행 경로가 소비하는 저장소 포트(`store.memoryConsolidation`).
 * 구현이 없으면 실행 경로는 fail-closed로 종료하며 모델을 호출하지 않는다.
 */
export interface MemoryConsolidationStorePort {
  inspectCandidates(commodoreId: string, options?: MemoryConsolidationInspectOptions): MemoryConsolidationInspection;
  applyPlan(plan: MemoryConsolidationApplyPlanInput): MemoryConsolidationApplyResult;
  recordRunFailure(commodoreId: string, input: MemoryConsolidationRunFailureInput): void;
  recordRunDeferred(commodoreId: string, input: MemoryConsolidationRunDeferredInput): void;
}

export type MemoryConsolidationRequestStatus =
  | "started"
  | "queued"
  | "already_running"
  | "no_candidates"
  | "unavailable";

export interface MemoryConsolidationRequestResult {
  readonly status: MemoryConsolidationRequestStatus;
  readonly runId?: string;
  readonly reason?: string;
}

export type MemoryConsolidationRunStatus =
  | "applied"
  | "skipped"
  | "deferred"
  | "cancelled"
  | "failed";

export interface MemoryConsolidationRunOutcome {
  readonly status: MemoryConsolidationRunStatus;
  readonly trigger?: MemoryConsolidationTrigger;
  readonly runId?: string;
  readonly reason?: string;
  readonly error?: string;
  readonly candidateCount?: number;
  readonly actionCount?: number;
}
