/** 모델 배정이 읽는 노출 목록과 누적 배정. */
import { isProviderCatalogVisible } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import type { CatalogModel, EffortExposure, CatalogProvider, ModelReasoningEffort } from "../models.js";
import { findCatalogModel } from "../models.js";
import type { ModelQuotaSnapshot } from "./quota-snapshot.js";
import { evaluateModelCandidateModels } from "./routing-allowance.js";

export interface ModelAssignmentExposure {
  readonly delegationModels: readonly CatalogModel[];
  readonly effortExposure?: EffortExposure;
  readonly providerPriority?: readonly CatalogProvider[];
  readonly quota?: ModelQuotaSnapshot;
  readonly distribution?: ModelRoutingDistribution;
}
/** 로그인 술어를 통과한 노출 모델. `critical` 제외 전의 가시 집합이다. */
export function visibleDelegationModels(exposure: Pick<ModelAssignmentExposure, "delegationModels" | "quota">): readonly CatalogModel[] {
  return exposure.delegationModels.filter((model) =>
    isProviderCatalogVisible(exposure.quota?.[model.provider]?.status));
}

/** 쿼터 관측 이후 확정된 배정을 보완한다. 병렬 판단은 같은 스냅샷을 읽을 수 있다. */
export class ModelRoutingDistribution {
  private readonly providers = new Map<CatalogProvider, { observedAt?: number; assignments: number }>();

  snapshot(exposure: ModelAssignmentExposure) {
    const providers: Partial<Record<CatalogProvider, { observedAt?: number; assignments: number }>> = {};
    for (const provider of new Set(visibleDelegationModels(exposure).map(model => model.provider))) {
      const observedAt = exposure.quota?.[provider]?.fetchedAt;
      const previous = this.providers.get(provider);
      // 캐시 재조회나 stale 반환이 아니라 더 새로운 관측이 들어온 경우에만 집계를 초기화한다.
      if (!previous || (observedAt !== undefined && (previous.observedAt === undefined || observedAt > previous.observedAt))) {
        this.providers.set(provider, { observedAt, assignments: 0 });
      }
      providers[provider] = { ...this.providers.get(provider)! };
    }
    return { providers };
  }

  record(provider: CatalogProvider, exposure: ModelAssignmentExposure) {
    this.snapshot(exposure);
    const entry = this.providers.get(provider);
    if (entry) entry.assignments += 1;
  }
}
