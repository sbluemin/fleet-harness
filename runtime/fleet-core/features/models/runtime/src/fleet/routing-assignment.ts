/** 위임 요청 계약과 실행 소유권 가드. 모델 배정은 코드 규칙이 담당한다. */
import { isProviderCatalogVisible } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import type { CatalogModel, EffortExposure, CatalogProvider, ModelReasoningEffort } from "../models.js";
import { findCatalogModel } from "../models.js";
import type { ModelQuotaSnapshot } from "./quota-snapshot.js";
import { evaluateModelCandidateModels } from "./routing-allowance.js";

export type ModelAssignmentSurface = "agent" | "stage";
export interface ModelAssignmentRequest {
  readonly surface: ModelAssignmentSurface;
  /** Agent 도구가 붙인 짧은 설명. 원장이 그대로 쓴다. */
  readonly description?: string;
  /** 호스트가 적은 모델. 명시된 공급자별 모델은 존중한다. */
  readonly requestedModel?: string;
  /**
   * 호스트가 적은 추론 강도.
   *
   * `agent` 표면에서는 **항상 없다** — `agent.spawn` 이벤트에 그 필드가 존재하지 않아 호스트가
   * 말할 방법이 없다. `stage`에서는 실려 온다. 계약을 한쪽에 맞춰 지우지 않고 둘 다 담되,
   * 부재를 정직하게 싣는다.
   */
  readonly requestedEffort?: string;
  /** 호스트가 부른 agent 종류. */
  readonly subagentType?: string;
  /** 부모의 문맥과 모델을 그대로 물려받는 실행인가. */
  readonly fork?: boolean;
  /** 이 agent를 누가 제공하는가. 내장은 `engine`. */
  readonly providerPlugin?: string;
  /** 이 세션이 배정했다가 거절당한 모델. 다시 고르지 않는다. */
  readonly unreachable?: readonly string[];
}

/** Console이 돌려주는 답. `model`이 없으면 훅은 아무것도 재작성하지 않는다. */
export interface ModelAssignmentDecision {
  /** 실어 줄 모델 id. 없으면 세션 모델을 그대로 탄다. */
  readonly model?: string;
  /** 함께 요청할 추론 강도. 강도를 지원하지 않는 모델에는 없다. */
  readonly effort?: string;
  /** 이 실행이 무엇으로 도는지, 사람이 읽는 이름. */
  readonly label: string;
  /** 왜 그것이 됐는지 한 줄. */
  readonly because: string;
}

export interface ModelAssignmentExposure {
  readonly delegationModels: readonly CatalogModel[];
  readonly effortExposure?: EffortExposure;
  readonly providerPriority?: readonly CatalogProvider[];
  readonly quota?: ModelQuotaSnapshot;
  readonly providerLoad?: Map<string, number>;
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

/** 하위 위임은 쿼터 여유가 같을 때만 누적 배정이 적은 공급자를 앞세운다. */
export function delegationCandidateModels(
  exposure: ModelAssignmentExposure,
  now = Date.now(),
): readonly CatalogModel[] {
  const load = (model: CatalogModel) => exposure.providerLoad?.get(model.provider) ?? 0;
  const delegationModels = [...exposure.delegationModels].sort((a, b) => load(a) - load(b));
  return evaluateModelCandidateModels({ ...exposure, delegationModels }, now).map(entry => entry.model);
}

export function requestedDelegationModel(request: ModelAssignmentRequest, exposure: ModelAssignmentExposure, now = Date.now()): string | undefined {
  if (request.surface !== "agent" || !request.requestedModel) return undefined;
  const requested = findCatalogModel(request.requestedModel);
  // Claude family aliases are tier hints, not explicit non-Claude coordinates.
  if (!requested || requested.provider === "claude") return undefined;
  // 지정한 모델만 검사해 다른 공급자의 먼저 쓰기가 이 선택을 가로막지 않게 한다.
  const delegationModels = exposure.delegationModels.filter(model => model.id === requested.id);
  return delegationCandidateModels({ ...exposure, delegationModels }, now)[0]?.id;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * 훅이 보낸 본문을 판정이 읽는 사실로 옮긴다. 본문은 신뢰할 수 없는 입력이므로 아는 필드만
 * 꺼내고 모르는 것은 버린다.
 */
export function parseModelAssignmentRequest(body: unknown): ModelAssignmentRequest {
  const raw = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const unreachable = Array.isArray(raw.unreachable)
    ? raw.unreachable.filter((entry): entry is string => typeof entry === "string")
    : undefined;
  return {
    surface: raw.surface === "stage" ? "stage" : "agent",
    ...(asString(raw.description) === undefined ? {} : { description: asString(raw.description) as string }),
    ...(asString(raw.requestedModel) === undefined ? {} : { requestedModel: asString(raw.requestedModel) as string }),
    ...(asString(raw.requestedEffort) === undefined ? {} : { requestedEffort: asString(raw.requestedEffort) as string }),
    ...(asString(raw.subagentType) === undefined ? {} : { subagentType: asString(raw.subagentType) as string }),
    ...(raw.fork === true ? { fork: true } : {}),
    ...(asString(raw.providerPlugin) === undefined ? {} : { providerPlugin: asString(raw.providerPlugin) as string }),
    ...(unreachable === undefined ? {} : { unreachable }),
  };
}
