import type { MemoryBranch } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreMemoryConsolidation, MemoryEvidenceItem } from "./memory-consolidation-store.js";

export {
  MEMORY_CONSOLIDATION_MIN_INTERVAL_MS as CONSOLIDATION_INTERVAL_MS,
  MEMORY_CONSOLIDATION_BURST_INTERVAL_MS as CONSOLIDATION_BURST_INTERVAL_MS,
  MEMORY_CONSOLIDATION_RETRY_DELAY_MS as CONSOLIDATION_RETRY_DELAY_MS,
  MEMORY_CONSOLIDATION_DIRTY_THRESHOLD as CONSOLIDATION_MIN_CHANGED_REFS,
  MEMORY_CONSOLIDATION_STALE_THRESHOLD as CONSOLIDATION_MIN_STALE_REFS,
  MEMORY_CONSOLIDATION_BURST_DIRTY_THRESHOLD as CONSOLIDATION_BURST_CHANGED_REFS,
  MEMORY_CONSOLIDATION_BURST_ADDED_THRESHOLD as CONSOLIDATION_BURST_ADDED_REFS,
  MEMORY_CONSOLIDATION_PRESSURE_ENTRIES as CONSOLIDATION_PRESSURE_ENTRIES,
  MEMORY_CONSOLIDATION_PRESSURE_THRESHOLD as CONSOLIDATION_PRESSURE_THRESHOLD,
  MEMORY_CONSOLIDATION_MAX_CANDIDATES as CONSOLIDATION_MAX_CANDIDATES,
} from "./memory-consolidation-store.js";
export type {
  MemoryConsolidationTrigger, MemoryConsolidationAction, MemoryConsolidationHeldAction, MemoryConsolidationPatch, MemoryConsolidationInspection,
  MemoryConsolidationInspectMode as MemoryConsolidationMode, MemoryConsolidationPlan as MemoryConsolidationApplyPlanInput,
  MemoryConsolidationCandidate as MemoryConsolidationInspectedCandidate, MemoryEvidenceItem as MemoryConsolidationCitedEvidence,
} from "./memory-consolidation-store.js";
export const CONSOLIDATION_MAX_EVIDENCE_ITEMS = 24;
export const CONSOLIDATION_MAX_EVIDENCE_EXCERPT = 400;
export const CONSOLIDATION_MAX_LEDGER_SEARCHES = 10;
export const CONSOLIDATION_MAX_INPUT_BYTES = 320 * 1024;
export const CONSOLIDATION_TIMEOUT_MS = 300_000;
export type MemoryConsolidationStorePort = Pick<CommodoreMemoryConsolidation, "inspectCandidates" | "applyPlan" | "recordRunFailure" | "recordRunDeferred">;

export interface MemoryConsolidationModelCandidate {
  readonly ref: string;
  readonly branch: MemoryBranch;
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
export interface MemoryConsolidationModelEvidence {
  readonly id: string;
  readonly kind: MemoryEvidenceItem["kind"];
  readonly at: string;
  readonly title?: string;
  readonly status?: string;
  readonly objectiveId?: string;
  readonly relatedRefs: readonly string[];
  readonly excerpt: string;
}
export interface MemoryConsolidationModelBatchMeta {
  readonly index: number;
  readonly total: number;
}
export interface MemoryConsolidationModelInput {
  readonly runId: string;
  readonly trigger: import("./memory-consolidation-store.js").MemoryConsolidationTrigger;
  readonly now: string;
  readonly scope: "all" | MemoryBranch;
  readonly batch?: MemoryConsolidationModelBatchMeta;
  readonly maxCandidates: number;
  readonly index: string;
  readonly candidates: readonly MemoryConsolidationModelCandidate[];
  readonly evidence: readonly MemoryConsolidationModelEvidence[];
}
export interface MemoryConsolidationRequestResult {
  readonly status: "started" | "queued" | "already_running" | "no_candidates" | "unavailable";
  readonly runId?: string;
  readonly reason?: string;
}
export interface MemoryConsolidationRunOutcome {
  readonly status: "applied" | "skipped" | "deferred" | "cancelled" | "failed";
  readonly trigger?: MemoryConsolidationModelInput["trigger"];
  readonly runId?: string;
  readonly reason?: string;
  readonly error?: string;
  readonly candidateCount?: number;
  readonly actionCount?: number;
}
