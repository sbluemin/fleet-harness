/** 위임 요청 계약과 실행 소유권 가드. 모델 배정은 코드 규칙이 담당한다. */
import { isProviderCatalogVisible } from "@fleet-console/protocol/features/ai-gateway/runtime/src/model-family";
import { toRoutingLabel } from "./routing-table.js";
import { FLEET_EXECUTION_AGENT_TYPE } from "@fleet-console/agent-runtime/fleet";
import type { GatewayModel, GatewayEffortExposure, GatewayProvider, GatewayReasoningEffort } from "../models.js";
import { toClaudeGatewayModelId } from "../downstream/harness/claude-code/discovery.js";
import type { GatewayQuotaSnapshot } from "./quota-snapshot.js";
import { evaluateGatewayCandidateModels } from "./routing-allowance.js";

export type GatewayAssignmentSurface = "agent" | "stage";
export interface GatewayAssignmentRequest {
  readonly surface: GatewayAssignmentSurface;
  /** Agent 도구가 붙인 짧은 설명. 원장이 그대로 쓴다. */
  readonly description?: string;
  /** 호스트가 적은 모델. 명시된 Gateway 모델은 존중한다. */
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
export interface GatewayAssignmentDecision {
  /** 실어 줄 모델 id. 없으면 세션 모델을 그대로 탄다. */
  readonly model?: string;
  /** 함께 요청할 추론 강도. 강도를 지원하지 않는 모델에는 없다. */
  readonly effort?: string;
  /** 이 실행이 무엇으로 도는지, 사람이 읽는 이름. */
  readonly label: string;
  /** 왜 그것이 됐는지 한 줄. */
  readonly because: string;
}

export interface GatewayAssignmentExposure {
  readonly delegationModels: readonly GatewayModel[];
  readonly effortExposure?: GatewayEffortExposure;
  readonly providerPriority?: readonly GatewayProvider[];
  readonly quota?: GatewayQuotaSnapshot;
  readonly providerLoad?: Map<string, number>;
  readonly distribution?: GatewayRoutingDistribution;
}
export interface GatewayRoutingCandidate {
  readonly model: string;
  readonly label: string;
  readonly provider: GatewayProvider;
  readonly effort?: GatewayReasoningEffort;
}
export function unassigned(because: string): GatewayAssignmentDecision {
  return { label: "session model", because };
}

/** 로그인 술어를 통과한 노출 모델. `critical` 제외 전의 가시 집합이다. */
export function visibleDelegationModels(exposure: Pick<GatewayAssignmentExposure, "delegationModels" | "quota">): readonly GatewayModel[] {
  return exposure.delegationModels.filter((model) =>
    isProviderCatalogVisible(exposure.quota?.[model.provider]?.status, model.provider));
}

/** 쿼터 관측 이후 확정된 배정을 보완한다. 병렬 판단은 같은 스냅샷을 읽을 수 있다. */
export class GatewayRoutingDistribution {
  private readonly providers = new Map<GatewayProvider, { observedAt?: number; assignments: number }>();

  snapshot(exposure: GatewayAssignmentExposure) {
    const providers: Partial<Record<GatewayProvider, { observedAt?: number; assignments: number }>> = {};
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

  record(provider: GatewayProvider, exposure: GatewayAssignmentExposure) {
    this.snapshot(exposure);
    const entry = this.providers.get(provider);
    if (entry) entry.assignments += 1;
  }
}

/**
 * 위임 후보. 켠 모델 가운데 로그인 술어를 통과하고 `critical`이 아닌 모델을 여유 순(`unknown`은 끝 무순위)으로 돌려준다.
 * 후보가 비어도 숨긴 공급자나 `critical` 모델로 폴백하지 않는다.
 */
export function delegationCandidateModels(
  exposure: Pick<GatewayAssignmentExposure, "delegationModels" | "quota">,
  now = Date.now(),
): readonly GatewayModel[] {
  return evaluateGatewayCandidateModels(exposure, now).map((entry) => entry.model);
}

export function isDelegableGatewayModel(id: string, exposure: GatewayAssignmentExposure, now = Date.now()): boolean {
  return delegationCandidateModels(exposure, now).some(model => toClaudeGatewayModelId(model) === id);
}
export function guardGatewayRoutingAssignment(request: GatewayAssignmentRequest, exposure: GatewayAssignmentExposure): GatewayAssignmentDecision | undefined {
  if (request.fork) return unassigned("a fork inherits the parent's context and model");
  if (request.subagentType !== FLEET_EXECUTION_AGENT_TYPE && request.providerPlugin !== undefined && request.providerPlugin !== "engine") {
    return unassigned("this agent's definition chooses its model");
  }
  if (request.surface === "agent" && request.requestedModel?.startsWith("claude-gateway--") && isDelegableGatewayModel(request.requestedModel, exposure)) {
    return { model: request.requestedModel, label: toRoutingLabel(request.requestedModel),
      ...(request.requestedEffort === undefined ? {} : { effort: request.requestedEffort }),
      because: "already carried a gateway model" };
  }
  return undefined;
}
function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * 훅이 보낸 본문을 판정이 읽는 사실로 옮긴다. 본문은 신뢰할 수 없는 입력이므로 아는 필드만
 * 꺼내고 모르는 것은 버린다.
 */
export function parseGatewayAssignmentRequest(body: unknown): GatewayAssignmentRequest {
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
