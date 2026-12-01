import type { CleanupPort } from "@fleet-console/infra/http/host-ports";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { ModelRosterHost } from "./model-ports.js";
import type { ObjectiveLaunchVariantGroup, ObjectiveLaunchVariantRow } from "../../objectives/shared/records/types.js";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { MODEL_ROSTER_CHANGED_CHANNEL, ROSTER_FALLBACK_GROUP_ID, ROSTER_FALLBACK_MODEL, isModelRosterRole, isModelRosterTarget, resolveRosterCoordinate, type ModelCoordinate, type ModelRoster, type ModelRosterRole, type ModelRosterRow, type ModelRosterTarget, type ResolvedWireCoordinate } from "../shared/models.js";
import type { RuntimeModel } from "@fleet-console/agent-runtime/canonical";
import { toAntigravityModelId } from "@fleet-console/ai-gateway/model-family";
import {
  bareModelName,
  buildGatewayModelQuota,
  catalogModelIntelligence,
  catalogAntigravityModelIntelligence,
  CLAUDE_COMPAT_CONTEXT_WINDOW,
  CLAUDE_DEFAULT_CONTEXT_WINDOW,
  exposableEffortLadder,
  findClaudeGatewayModel,
  gatewayModelContextWindow,
  GATEWAY_PROVIDER_NAMES,
  GATEWAY_PROVIDERS,
  resolveAiGatewaySelection,
  toClaudeGatewayModelId,
  visibleGatewayModels,
  type GatewayModel,
  type GatewayProvider,
  type GatewayReasoningEffort,
  type AiGatewayStoredSettings,
  type ProviderStatusMap,
} from "@fleet-console/ai-gateway";

/**
 * 모델 로스터 — Console의 모든 모델 선택지(새 세션·Objectives·Settings·플러그인)가 읽는 유일한 원천.
 *
 * 로그인된 공급자의 카탈로그 전체를 런치 카탈로그와 같은 `ObjectiveLaunchVariantGroup[]` 모양으로 투영한다.
 * 켠 목록(위임 후보)과는 무관하다. 행의 `launch.model`은 정준 id(실행 id)다 — Claude는 Claude Code
 * 별칭(`opus[1m]`), 나머지는 scoped id(`codex--gpt-6-luna`). 강도 축은 카탈로그 사다리 전체다.
 * Claude CLI 설치 여부와 무관하므로 Agent SDK 세션도 같은 목록을 본다.
 */

/** 런치 메뉴의 강도 어휘 원본. 채팅 좌표 칩이 같은 어휘를 쓰도록 테스트가 두 표를 맞물린다. */
export const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "LOW",
  medium: "MED",
  high: "HIGH",
  xhigh: "XHIGH",
  max: "MAX",
};

/** launch 대상의 일상 축. max는 모델이 실제로 내놓을 때만 선다. */
const LAUNCH_ORDINARY_AXIS = ["low", "medium", "high", "xhigh", "max"] as const;

export function modelRosterGroupId(provider: GatewayProvider | "antigravity"): string {
  return `gateway:${provider}`;
}

/**
 * Claude 공급자를 맨 앞에, 같은 Claude 가족을 API 키로 서빙하는 Anthropic을 그 바로 뒤에, 나머지는 GATEWAY_PROVIDERS
 * 순서로 — 클라이언트의 공급자 순서(글리프·라우팅 풀·Quota)와 같은 규칙. 같은 모델의 두 경로가 나란히 보인다.
 */
const ROSTER_PROVIDER_ORDER: readonly GatewayProvider[] = [
  "claude",
  "anthropic",
  ...GATEWAY_PROVIDERS.filter((provider) => provider !== "claude" && provider !== "anthropic"),
];

/**
 * 빈 로스터의 launch 카탈로그 — 최후 폴백 좌표(Sonnet 1M) 한 행만 둔 띠. 실행 표면이 모델 행 없이 멈추지 않게 하고,
 * 그 띠 id로 「폴백」임을 드러낸다. 강도 축은 launch 대상의 전체 축이다(서버가 실행 시 그대로 싣는다).
 */
export function buildRosterFallbackGroup(): ObjectiveLaunchVariantGroup {
  const model = ROSTER_FALLBACK_MODEL;
  const ordinary = ["low", "medium", "high", "xhigh", "max"] as const;
  return {
    id: ROSTER_FALLBACK_GROUP_ID,
    label: "Claude",
    rows: [{
      id: model,
      label: "Sonnet",
      launch: { model },
      contextWindow: CLAUDE_COMPAT_CONTEXT_WINDOW,
      effortAxis: [...ordinary],
      gatedEfforts: ["max"],
      chips: [...ordinary].map((effort) => effortChip(model, effort)),
    }],
  };
}

/** 정준 id(실행 id). Claude는 Claude Code 별칭, 나머지는 scoped id. */
export function canonicalGatewayModelId(model: GatewayModel): string {
  return model.provider === "claude" ? toClaudeGatewayModelId(model) : model.id;
}

/**
 * `statuses` 부재는 로그인 상태를 아직 모르는 것이다 — 카탈로그 전체가 보인다.
 * 맵에 없는 공급자도 같다. `signed_out`·`not_connected`만 빠진다. Claude의
 * `not_connected`는 사용량 수집 동의라 빠지지 않는다.
 */
export function buildModelRoster(
  target: ModelRosterTarget,
  statuses?: ProviderStatusMap,
): ModelRoster {
  const visible = visibleGatewayModels(statuses);
  const groups: ObjectiveLaunchVariantGroup[] = [];
  for (const provider of ROSTER_PROVIDER_ORDER) {
    const models = visible.filter((model) => model.provider === provider);
    if (models.length === 0) continue;
    groups.push({
      id: modelRosterGroupId(provider),
      label: GATEWAY_PROVIDER_NAMES[provider],
      rows: models.map((model) => toRosterRow(model, target)),
    });
  }
  return groups;
}

function toRosterRow(
  model: GatewayModel,
  target: ModelRosterTarget,
): ObjectiveLaunchVariantRow {
  const id = canonicalGatewayModelId(model);
  // 일상 단은 카탈로그 사다리 전체다 — ultra는 이 어휘에 없으니 여기서는 절대 나오지 않는다.
  const ordinary: readonly GatewayReasoningEffort[] = exposableEffortLadder(model);
  const contextWindow = rosterContextWindow(model, id);
  const base: ModelRosterRow = {
    id,
    // Claude 가족은 1M 한 좌표뿐이므로 이름이 곧 그 좌표다.
    label: bareModelName(model),
    launch: { model: id },
    ...buildGatewayModelQuota(model),
    ...(contextWindow ? { contextWindow } : {}),
    ...(model.fastSupported === true && model.fast !== true ? { fastSupported: true } : {}),
    ...(model.ultrafastSupported === true && model.fast !== true ? { ultrafastSupported: true } : {}),
  };
  if (ordinary.length === 0) return base;
  const scores = catalogModelIntelligence(model.id, ordinary) ?? {};
  if (target === "agent") {
    return {
      ...base,
      effortAxis: [...ordinary],
      chips: ordinary.map((effort) => effortChip(id, effort, scores[effort])),
    };
  }
  const hasMax = ordinary.includes("max");
  const effortAxis: readonly string[] = [...LAUNCH_ORDINARY_AXIS.filter((effort) => effort !== "max" || hasMax)];
  const gatedEfforts: readonly string[] = hasMax ? ["max"] : [];
  return {
    ...base,
    effortAxis,
    gatedEfforts,
    chips: ordinary.map((effort) => effortChip(id, effort, scores[effort])),
  };
}

function effortChip(model: string, effort: string, intelligence?: number) {
  return {
    id: effort,
    label: EFFORT_LABELS[effort] ?? effort.toUpperCase(),
    launch: { model, effort },
    ...(intelligence !== undefined ? { intelligence } : {}),
  };
}

const CLAUDE_ONE_MILLION_MARKER = "[1m]";

function rosterContextWindow(model: GatewayModel, id: string): number | undefined {
  // Claude Code는 두 좌표만 안다 — `[1m]` 표기가 1M 창을 켠다. Claude 가족의 실행 id는 늘 `[1m]`이다.
  if (model.provider === "claude") return id.endsWith("[1m]") ? CLAUDE_COMPAT_CONTEXT_WINDOW : CLAUDE_DEFAULT_CONTEXT_WINDOW;
  return gatewayModelContextWindow(model) ?? undefined;
}

/** 정준 id의 Agent SDK wire id. Claude는 별칭, 나머지는 Claude Code 디스커버리 표기(`claude-gateway--…`). */
export function rosterWireModelId(canonical: string): string {
  const model = findClaudeGatewayModel(canonical);
  return model ? toClaudeGatewayModelId(model) : canonical;
}

/**
 * 플러그인 서버 포트(`ctx.host.models`)와 HTTP 라우트가 함께 쓰는 로스터 읽기. 저장값을 매번 읽으므로
 * Gateway를 저장한 직후의 요청부터 새 로스터를 본다.
 */
export function createModelRosterHost(deps: {
  /**
   * 공급자 로그인 상태. 없으면, 또는 읽기에 실패하면 상태를 모르는 것으로 보고 카탈로그 전체를 보인다.
   */
  readonly readProviderStatuses?: () => ProviderStatusMap | undefined;
  readonly subscribe?: (listener: () => void) => () => void;
  /** Gateway 저장 설정. 켠 모델 목록(`enabled`)을 읽는다. 없거나 읽기에 실패하면 `enabled`는 null이다. */
  readonly readGatewaySettings?: () => AiGatewayStoredSettings | undefined;
  readonly readAntigravityModels?: () => readonly RuntimeModel[];
  /** 설치된 Claude Code에게 별칭이 가리키는 버전을 묻는다. 없으면 별칭 고정은 받은 값을 돌려준다. */
  readonly ensureClaudeNativeModels?: () => Promise<void>;
}): ModelRosterHost {
  const roster = (target: ModelRosterTarget, role?: ModelRosterRole): ModelRoster => {
    let statuses: ProviderStatusMap | undefined;
    try {
      statuses = deps.readProviderStatuses?.();
    } catch {
      // 상태 조회 실패는 숨기지 않는다 — 모르는 공급자는 카탈로그에 남긴다.
      statuses = undefined;
    }
    const groups = buildModelRoster(target, statuses);
    if (target !== "launch" || !isModelRosterRole(role)) return groups;
    const rows = deps.readAntigravityModels?.().map((row): ModelRosterRow => {
      const id = toAntigravityModelId(row.model.id);
      const intelligence = catalogAntigravityModelIntelligence(row.model.id, row.efforts?.map(level => level.id) ?? []);
      return {
        id, label: row.label, launch: { model: id },
        ...(row.efforts?.length ? {
          effortAxis: row.efforts.map(level => level.id),
          chips: row.efforts.map(level => ({ ...effortChip(id, level.id, intelligence?.[level.id]), label: level.label })),
        } : {}),
      };
    }) ?? [];
    return rows.length ? [...groups, { id: modelRosterGroupId("antigravity"), label: "Antigravity ACP", rows }] : groups;
  };
  return {
    roster,
    resolve: (stored: ModelCoordinate, target: ModelRosterTarget, fallback?: ModelCoordinate): ResolvedWireCoordinate => {
      const resolved = resolveRosterCoordinate(roster(target), stored, fallback ?? { model: ROSTER_FALLBACK_MODEL });
      return { ...resolved, wireModel: rosterWireModelId(resolved.model) };
    },
    pinClaudeVersion: async (wireModel: string): Promise<string> => {
      try {
        await deps.ensureClaudeNativeModels?.();
      } catch {
        // 조회 실패는 알던 표로 답한다 — 표가 없으면 별칭 그대로다.
      }
      const model = findClaudeGatewayModel(wireModel);
      if (model?.provider !== "claude" || model.upstreamId === undefined) return wireModel;
      return wireModel.endsWith(CLAUDE_ONE_MILLION_MARKER) ? `${model.upstreamId}${CLAUDE_ONE_MILLION_MARKER}` : model.upstreamId;
    },
    ...(deps.ensureClaudeNativeModels ? {
      warmClaudeVersions: () => { void deps.ensureClaudeNativeModels?.().catch(() => undefined); },
    } : {}),
    enabled: (): ReadonlySet<string> | null => {
      try {
        const settings = deps.readGatewaySettings?.();
        return settings ? new Set(resolveAiGatewaySelection(settings).models.map(canonicalGatewayModelId)) : null;
      } catch {
        return null;
      }
    },
    ...(deps.subscribe ? { subscribe: deps.subscribe } : {}),
  };
}

interface ModelRosterRouteContext {
  readonly host: {
    readonly http: Pick<HttpPort, "writeJson">;
    readonly security: Pick<HttpSecurityPort, "isTerminalAuthorized">;
    readonly events: Pick<EventPort, "publish" | "registerSseChannel">;
    readonly lifecycle: Pick<CleanupPort, "registerCleanup">;
  };
  registerRouter(path: string, handler: RouteHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void;
}

/**
 * `GET /api/v1/models/roster?target=launch|agent` 와 변경 브로드캐스트. 운영 카탈로그에 얹지 않는 이유: 카탈로그는
 * Claude CLI가 없으면 비지만 Agent SDK 세션의 선택지는 CLI 설치와 무관해야 한다.
 *
 * 돌려주는 `notify`는 로스터가 바뀐 직후 부른다 — 열린 모든 화면(다른 탭·모바일 포함)이 다시 읽는다.
 */
export function registerModelRosterRoutes(ctx: ModelRosterRouteContext, models: ModelRosterHost): { readonly notify: () => void } {
  ctx.host.lifecycle.registerCleanup(ctx.host.events.registerSseChannel(MODEL_ROSTER_CHANGED_CHANNEL));
  ctx.registerRouter("models/roster", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const query = new URL(req.url ?? "/", "http://localhost").searchParams;
    const target = query.get("target") ?? "launch";
    const role = query.get("role");
    if (!isModelRosterTarget(target)) { ctx.host.http.writeJson(res, 400, { error: "invalid_target" }); return true; }
    if (role !== null && !isModelRosterRole(role)) { ctx.host.http.writeJson(res, 400, { error: "invalid_role" }); return true; }
    const roster = models.roster(target, role ?? undefined);
    // Claude 행이 있으면 버전 이름을 채우러 간다 — 응답은 기다리지 않고, 표가 바뀌면 변경 알림이 다시 읽게 한다.
    // Anthropic API 키 행도 같은 동기화에서 버전을 받는다.
    if (roster.some((group) => group.id === modelRosterGroupId("claude") || group.id === modelRosterGroupId("anthropic"))) models.warmClaudeVersions?.();
    ctx.host.http.writeJson(res, 200, { target, roster });
    return true;
  }, [{ method: "GET", path: "", summary: "Read the model roster every Console model picker shares.", category: "Model Gateway", gate: "origin-write", transport: "http" }]);
  return { notify: () => ctx.host.events.publish(MODEL_ROSTER_CHANGED_CHANNEL, {}) };
}
