import type { OwnedProcessPort } from "@fleet-console/process";
import { CLI_AUTH_CHANGED_CHANNEL, type CliAuthState } from "@fleet-console/protocol/features/models/shared/oauth";
import { CLI_RUNTIMES_CHANGED_CHANNEL } from "@fleet-console/protocol/features/models/shared/cli-runtimes";
import { createCliRuntimeRoutes } from "./cli-runtimes.js";
import { cliAvailability } from "./cli-auth.js";
import type { ProviderDto } from "@fleet-console/protocol/features/models/shared/quota";
import type { QuotaSettingsHost } from "../../quota/host/storage.js";
import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { CleanupPort } from "@fleet-console/infra/http/host-ports";
import type { WorkspacePaths } from "../../workspace/host/path-port.js";
import type { RuntimeSession } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import path from "node:path";
import { bundledClaudeExecutablePath, readClaudeSupportedModels } from "@fleet-console/agent-runtime/claude";
import {
  createClaudeNativeModelSync,
  createQuotaLastGoodStore,
  createQuotaService,
  createAnthropicSpendLedger,
  parseModelQuotaSnapshot,
  CATALOG_PROVIDERS,
  ModelRoutingDistribution,
  buildModelCandidates,
  buildEnabledModels,
  catalogModelRuntime,
  decideModelRoutingBatch,
  findCatalogModel,
  NoEnabledCatalogModelsError,
  resolveModelPoolSelection,
  createModelSettingsStore,
  createProviderAuthService,
  DEFAULT_ROSTER_SEED_MODEL_IDS,
  ANTHROPIC_AUTH_PROVIDER_ID,
  type CatalogModelRuntime,
  type ModelAssignmentExposure,
  type CatalogProvider,
  type ProviderStatusMap,
} from "@fleet-console/models";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { chooseRoutingModels, parseRoutingAssignRequest, releaseAllRoutingSessions, releaseRoutingSession, routingAssignmentSignal, routingObjectiveId, type RoutingJudgeRequest } from "./routing-model.js";
import { createRuntimeHomes, type RuntimeHomes } from "./runtime-homes.js";
import { registerTerminalModelAuthRoutes } from "./model-auth-routes.js";
import { registerConsoleOAuthRoutes } from "./oauth-routes.js";

/**
 * 판정 대화를 연다. 공급자에 맞는 격리 홈은 `homes`로 고르고, Anthropic 키로 돈 판정의 비용은
 * `recordAnthropicCost`로 지출 원장에 남긴다.
 */
export type OpenRoutingJudgeRuntime = (
  request: RoutingJudgeRequest,
  homes: RuntimeHomes,
  recordAnthropicCost: (costUsd: number) => void,
) => Promise<RuntimeSession>;

interface ModelHostContext {
  readonly basePath: string;
  readonly dataDir: string;
  readonly host: {
    readonly paths: Pick<WorkspacePaths, "consoleDataDir" | "fleetDataDir">;
    readonly lifecycle: Pick<CleanupPort, "registerCleanup">;
    readonly http: Pick<HttpPort, "readJsonBody" | "writeJson">;
    readonly security: Pick<HttpSecurityPort, "isTerminalAuthorized">;
    readonly storage: Pick<QuotaSettingsHost, "read">;
    readonly events: Pick<import("@fleet-console/infra/http/host-ports").EventPort, "registerSseChannel" | "publish">;
  };
  registerRouter(path: string, handler: RouteHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void;
  /**
   * The Claude Code executable Console launches. Claude alias entries resolve against this
   * installation; absent leaves them unresolved.
   */
  readonly resolveClaudeExecutable?: () => Promise<string | undefined>;
  /** Console's owned-process port. The Claude CLI queried for supported models must be a child the Console's deadline ends. */
  readonly spawnAgentProcess: ClaudeProcessSpawner;
  readonly spawnCliAuthProcess: OwnedProcessPort["spawnOwned"] & ClaudeProcessSpawner;
  readonly readUserPaths: () => Promise<Readonly<Record<string, string>>>;
  readonly readAntigravityQuota: () => ProviderDto;
  readonly isLocalCliRequest: (req: import("node:http").IncomingMessage) => boolean;
  readonly resolveAgy: () => Promise<import("@fleet-console/agent-runtime/antigravity").AgyExecutable | undefined>;
  /** 각 모델 런타임 CLI(`claude`, `codex`, `antigravity`)의 설치 여부. 없으면 런타임 필터 없이 노출한다. */
  readonly readRuntimeAvailability?: () => Promise<Readonly<Record<CatalogModelRuntime, boolean>>>;
  readonly syncAntigravityAuth: (signedIn: boolean) => Promise<void>;
  readonly openJudge: OpenRoutingJudgeRuntime;
}

/** 판정 모델이 쓰는 계정 축. 카탈로그에 없는 값은 Claude 구독으로 본다(런타임 판별과 같은 기본값). */
function judgeProvider(model: string): CatalogProvider {
  return findCatalogModel(model)?.provider ?? "claude";
}

export function startModelPool(ctx: ModelHostContext) {
  // 선별과 자격증명은 이 Console 인스턴스의 슬롯에 산다. 호스트는 자리와 옛 자리만 알려 주고,
  // 저장 형태·검증·승계 판단은 core-models가 소유한다.
  const authService = createProviderAuthService({
    dataDir: ctx.host.paths.consoleDataDir,
    legacyDirs: [ctx.host.paths.fleetDataDir],
  });
  const modelSettingsStore = createModelSettingsStore({
    dataDir: ctx.host.paths.consoleDataDir,
    // 바로 앞 자리인 Fleet 루트에서만 한 번 승계한다.
    legacyDirs: [ctx.host.paths.fleetDataDir],
  });
  // 모델 로스터 일회 이행(표식으로 멱등) — 키 부재면 Claude 항목을 써 넣고, Claude 없는 비어 있지 않은 목록에는 더한다.
  // 빈 배열·Claude가 이미 있는 목록은 그대로 둔다. 승계(legacyDirs)를 먼저 마친 뒤 판단한다.
  try {
    modelSettingsStore.seedModels(DEFAULT_ROSTER_SEED_MODEL_IDS);
  } catch {
    // 잠금 경합·승계 미결은 결론이 아니다 — 이번 기동은 빈 로스터(sonnet 폴백)로 서고 다음 기동이 다시 시도한다.
  }
  ctx.host.lifecycle.registerCleanup(() => releaseAllRoutingSessions());
  /**
   * 공급자별 누적 배정 수. 이 Console 프로세스가 소유한다.
   *
   * 고정 목록의 머리만 집으면 같은 등급의 팬아웃이 전원 한 모델로 몰린다. 세션마다 따로
   * 세면 동시에 뜬 세션들이 저마다 처음인 줄 알고 같은 공급자를 고르므로, 한 자리에서 센다.
   */
  const providerLoad = new Map<string, number>();
  const distribution = new ModelRoutingDistribution();
  // 저장된 연결 동의는 유지하되 공급자 조회와 캐시는 이 인스턴스 하나가 소유한다.
  // 옛 개인 홈에 대한 동의는 새 격리 홈으로 옮기지 않는다.
  const isConnected = async (id: string) => (await ctx.host.storage.read()).claudeAccountIds?.includes(id) === true;
  const providerStatusListeners = new Set<() => void>();
  ctx.host.lifecycle.registerCleanup(ctx.host.events.registerSseChannel(CLI_AUTH_CHANGED_CHANNEL));
  const notify = () => ctx.host.events.publish(CLI_AUTH_CHANGED_CHANNEL, {});
  const changed = (state: CliAuthState) => {
    // 사용량 동의는 읽기만 한다. 공식 상태나 계정이 바뀌면 지난 계정의 관측을 먼저 버린다.
    if (state.provider === "claude") {
      void quota.syncClaudeAuth().catch(() => undefined);
    } else {
      const signedIn = state.status === "signed_in";
      void ctx.syncAntigravityAuth(signedIn).then(() => {
        // 팝오버가 먼저 읽은 빈 수치를 채운다. auth 재조회가 아닌 요약 갱신만 유도한다.
        if (signedIn) for (const listener of providerStatusListeners) listener();
      }).catch(() => undefined);
    }
    for (const listener of providerStatusListeners) listener();
  };
  // 계정 = 격리 홈. 로그인·갱신은 각 CLI가 그 홈에서 하고, Fleet은 홈을 고르고 쿼터를 읽기만 한다.
  const homes = createRuntimeHomes({
    dataDir: ctx.host.paths.consoleDataDir,
    authService,
    spawn: ctx.spawnCliAuthProcess,
    resolveAgy: ctx.resolveAgy,
    resolveClaude: async () => (await ctx.resolveClaudeExecutable?.()) ?? bundledClaudeExecutablePath() ?? undefined,
    usageConnected: isConnected,
    changed,
    notify,
    accountsChanged: () => { void quota.syncAccounts(true); },
  });
  ctx.host.lifecycle.registerCleanup(() => homes.dispose());
  registerConsoleOAuthRoutes(ctx, "codex", "Codex", homes.codex);
  registerConsoleOAuthRoutes(ctx, "claude", "Claude", homes.claude);
  registerConsoleOAuthRoutes(ctx, "antigravity", "Antigravity", homes.antigravity);
  registerTerminalModelAuthRoutes(ctx, {
    authService,
    // API 키 저장·삭제 직후 홈이 쥔 키를 버리고 상태를 다시 읽어 메뉴·지출 카드가
    // 캐시 수명(5분)을 기다리지 않고 새 로그인 상태를 보게 한다.
    onChanged: (provider, signedIn) => {
      if (provider !== "anthropic") return;
      homes.invalidate("anthropic");
      if (signedIn) void quota.getSummary({ forceProvider: "anthropic" }).catch(() => undefined);
      else quota.record("anthropic", { status: "signed_out" });
    },
  });
  // Anthropic 지출 원장 — Claude 실행이 보고한 비용을 누적하고, 예산 상한과 마지막 거절 사유를 싣는다.
  // 값이 바뀌면 사용량 캐시를 만료시켜 다음 조회가 새 값을 읽는다.
  let expireAnthropicQuota: (() => void) | undefined;
  const anthropicLedger = createAnthropicSpendLedger({
    filePath: path.join(ctx.host.paths.consoleDataDir, "ai-gateway", "anthropic-spend.json"),
    onChange: () => expireAnthropicQuota?.(),
  });
  const recordAnthropicCost = (costUsd: number): void => anthropicLedger.recordCostUsd(costUsd);
  const quota = createQuotaService({
    ...homes.collectors,
    isClaudeConnected: async (pin) => !!pin && isConnected(pin.id),
    isClaudeSignedOut: () => cliAvailability(homes.claude.peek())?.status === "signed_out",
    onProviderStatusChanged: () => {
      for (const listener of providerStatusListeners) listener();
    },
    // 마지막 성공 사용량. Console 슬롯(격리 실행이면 격리 루트) 아래. 키·토큰은 넣지 않는다.
    lastGoodStore: createQuotaLastGoodStore({
      filePath: path.join(ctx.host.paths.consoleDataDir, "ai-gateway", "quota-last-good.json"),
    }),
    // Anthropic은 크레딧 잔액을 읽을 API가 없다(2026-11-18 실측: 워크스페이스 키 401, 조직 범위 키 403). 키가
    // 저장돼 있는지만 보고, 지출·예산·거절은 원장이 답한다 — 키가 없으면 미로그인(signed_out)이라
    // 모델 메뉴에서 빠지고 지출도 싣지 않는다.
    fetchAnthropic: async () => {
      const apiKey = await authService.getApiKey(ANTHROPIC_AUTH_PROVIDER_ID);
      if (apiKey === undefined || apiKey.trim().length === 0) return { status: "signed_out" };
      const at = Date.now();
      const reading = anthropicLedger.read(at);
      return {
        status: "ok",
        fetchedAt: at,
        spend: reading.spend,
        ...(reading.block !== undefined ? { block: reading.block } : {}),
      };
    },
  });
  expireAnthropicQuota = () => quota.expire("anthropic");
  // 지출 예산 — Quota 패널의 카드가 지출 금액 옆에서 넣고 지운다. 저장(같은 금액 포함)과 삭제(`usd: null`)
  // 모두 누적 지출을 0으로 초기화한다. 저장 자리는 원장과 같은 파일이라 지출과 예산이 한 잠금 아래에서 함께 읽힌다.
  ctx.registerRouter("models/quota/anthropic-budget", async ({ req, res }) => {
    if (req.method !== "POST") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    if (!req.headers["content-type"]?.includes("application/json")) { ctx.host.http.writeJson(res, 415, { error: "json_required" }); return true; }
    let body: unknown;
    try {
      body = await ctx.host.http.readJsonBody<unknown>(req);
    } catch {
      body = null;
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      ctx.host.http.writeJson(res, 400, { error: "invalid_budget_request" }); return true;
    }
    const fields = Object.keys(body);
    if (fields.length !== 1 || !("usd" in body)) {
      ctx.host.http.writeJson(res, 400, { error: "invalid_budget_request" }); return true;
    }
    const usd = (body as { readonly usd?: unknown }).usd;
    if (usd === null) {
      anthropicLedger.clearBudget();
    } else if (!anthropicLedger.setBudget(usd)) {
      ctx.host.http.writeJson(res, 400, { error: "invalid_budget" }); return true;
    }
    ctx.host.http.writeJson(res, 200, { ok: true });
    return true;
  }, [{ method: "POST", path: "", summary: "Set or clear the Anthropic spend budget.", category: "Models", gate: "origin-write", transport: "http" }]);

  ctx.registerRouter("models/quota", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const url = new URL(req.url ?? "/", "http://localhost");
    const provider = url.searchParams.get("forceProvider");
    // Antigravity 사용량은 Quota 호스트가 따로 읽으므로 여기서 강제 갱신 대상이 아니다.
    if (provider !== null && (!CATALOG_PROVIDERS.includes(provider as CatalogProvider) || provider === "antigravity")) {
      ctx.host.http.writeJson(res, 400, { error: "invalid_provider" }); return true;
    }
    const force = url.searchParams.get("force") === "1";
    // `stale=1`: 만료된 캐시라도 먼저 돌려주고 갱신은 뒤에서 돈다. 명시적 새로고침은 기다리는 것이
    // 계약이라 force와 함께 오면 무시한다. `revalidating`은 이 응답에만 실린다 — 호출자가 HTTP 너머라
    // 캐시에서 나온 값인지 알 길이 이것뿐이고, 공유 DTO는 넓히지 않는다. 진행 중인 갱신에는 다음
    // 일반 요청이 single-flight로 합류한다.
    // 표시 정보는 계정 행을 요청한 화면에만 싣는다. CLI·배정은 단일 선택값만 본다.
    const showAccounts = url.searchParams.get("codexAccounts") === "1";
    const view = (value: Awaited<ReturnType<typeof quota.getSummary>>) => showAccounts ? value : { providers: value.providers };
    if (!force && provider === null && url.searchParams.get("stale") === "1") {
      await quota.syncAccounts();
      const cached = quota.readCachedSummary();
      if (cached?.expired === true) {
        void quota.getSummary().catch(() => undefined);
        ctx.host.http.writeJson(res, 200, { ...view(cached.summary), revalidating: true });
        return true;
      }
      if (cached && showAccounts) {
        ctx.host.http.writeJson(res, 200, cached.summary);
        return true;
      }
    }
    const summary = await quota.getSummary({
      force,
      ...(provider === null ? {} : { forceProvider: provider as Exclude<CatalogProvider, "antigravity"> }),
    });
    ctx.host.http.writeJson(res, 200, view(summary));
    return true;
  }, [{ method: "GET", path: "", summary: "Read or explicitly refresh the shared model quota cache.", category: "Models", gate: "origin-write", transport: "http" }]);
  function currentExposure(runtimes?: Readonly<Record<CatalogModelRuntime, boolean>>): ModelAssignmentExposure {
    const settings = modelSettingsStore.read();
    const selection = resolveModelPoolSelection(settings);
    const delegationModels = runtimes
      ? selection.delegationModels.filter((model) => runtimes[catalogModelRuntime(model.id)] !== false)
      : selection.delegationModels;
    // 후보·판단 입력·배정 직전 재확인이 같은 캐시를 읽는다. agy 갱신은 Quota 호스트만 한다.
    const summary = quota.peekSummary();
    const allowance = parseModelQuotaSnapshot({
      providers: {
        ...summary?.providers,
        claude: cliAvailability(homes.claude.peek(), summary?.providers.claude),
        antigravity: cliAvailability(homes.antigravity.peek(), ctx.readAntigravityQuota()),
      },
    });
    return {
      delegationModels,
      ...(selection.effortExposure === undefined ? {} : { effortExposure: selection.effortExposure }),
      ...(selection.providerPriority === undefined ? {} : { providerPriority: selection.providerPriority }),
      ...(allowance === undefined ? {} : { quota: allowance }),
      providerLoad,
      distribution,
    };
  }
  const readProviderStatuses = (): ProviderStatusMap | undefined => {
    const summary = quota.peekSummary();
    return {
      claude: cliAvailability(homes.claude.peek(), summary?.providers.claude)?.status,
      antigravity: cliAvailability(homes.antigravity.peek(), ctx.readAntigravityQuota())?.status,
      codex: summary?.providers.codex.status,
      // Anthropic 키의 유무가 크레딧 모델의 메뉴 노출을 가른다.
      anthropic: summary?.providers.anthropic.status,
    } satisfies ProviderStatusMap;
  };
  /** 설정 카드의 코드 규칙 후보. 갱신은 비동기로, 응답은 현재 캐시와 설치 런타임으로 낸다. */
  const readCandidates = async () => {
    void quota.getSummary().catch(() => undefined);
    const runtimes = await ctx.readRuntimeAvailability?.();
    return buildModelCandidates(currentExposure(runtimes));
  };
  ctx.registerRouter("models/candidates", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    ctx.host.http.writeJson(res, 200, await readCandidates());
    return true;
  }, [{ method: "GET", path: "", summary: "Read eligible candidate models ordered by quota headroom.", category: "Models", gate: "origin-write", transport: "http" }]);
  /** `enabled-models` 라우트와 `fleet-models` models 도구가 같은 본문을 읽는다. 로그인 상태와 런타임 CLI 설치가 목록을 가른다. */
  const readEnabledModels = async () => {
    void quota.getSummary().catch(() => undefined);
    const runtimes = await ctx.readRuntimeAvailability?.();
    return buildEnabledModels(currentExposure(runtimes));
  };
  ctx.registerRouter("models/enabled-models", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    ctx.host.http.writeJson(res, 200, await readEnabledModels());
    return true;
  }, [{ method: "GET", path: "", summary: "Read enabled models in settings order, without quota pressure.", category: "Models", gate: "origin-write", transport: "http" }]);
  // 판정도 실행과 같은 격리 홈에서 돈다. 계정이 바뀌면 개정이 달라져 다음 판정은 새 대화로 연다.
  const openJudge = (request: RoutingJudgeRequest) => ctx.openJudge(request, homes, recordAnthropicCost);
  const readJudgeRevision = (model: string) => homes.revision(judgeProvider(model));
  ctx.registerRouter("models/routing-assign", async ({ req, res }) => {
    if (req.method !== "POST") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    if (!req.headers["content-type"]?.includes("application/json")) { ctx.host.http.writeJson(res, 415, { error: "json_required" }); return true; }
    const input = parseRoutingAssignRequest(await ctx.host.http.readJsonBody<unknown>(req));
    if (!input) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    void quota.getSummary().catch(() => undefined);
    const runtimes = await ctx.readRuntimeAvailability?.();
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    res.once("close", abort);
    if (res.destroyed) controller.abort();
    const assignmentSignal = routingAssignmentSignal(input.objectiveId, input.judge, controller.signal);
    try {
      const decisions = await decideModelRoutingBatch(input.items, currentExposure(runtimes), {
        target: input.target,
        choose: (question, signal) => chooseRoutingModels({
          ...question, ...(signal ? { signal } : {}), objectiveId: input.objectiveId, judge: input.judge,
          readProviderStatuses, openJudge, readRevision: readJudgeRevision,
        }),
        ...(input.commander ? { commanderAssignment: input.commander } : {}),
        refreshExposure: () => currentExposure(runtimes), signal: assignmentSignal,
      });
      assignmentSignal.throwIfAborted();
      if (!res.destroyed) ctx.host.http.writeJson(res, 200, { decisions });
    } catch (error) {
      if (res.destroyed || controller.signal.aborted) return true;
      if (assignmentSignal.aborted) ctx.host.http.writeJson(res, 409, { error: "routing_session_disposed" });
      else if (error instanceof NoEnabledCatalogModelsError) ctx.host.http.writeJson(res, 409, { error: "no_enabled_models" });
      else throw error;
    } finally { res.off("close", abort); }
    return true;
  }, [{ method: "POST", path: "", summary: "Route tasks with the commodore judge, then deterministic fallbacks.", category: "Models", gate: "origin-write", transport: "http" }]);
  ctx.registerRouter("models/routing-session/dispose", async ({ req, res }) => {
    if (req.method !== "POST") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    if (!req.headers["content-type"]?.includes("application/json")) { ctx.host.http.writeJson(res, 415, { error: "json_required" }); return true; }
    const body = await ctx.host.http.readJsonBody<unknown>(req);
    const objectiveId = routingObjectiveId(body && typeof body === "object" ? (body as { objectiveId?: unknown }).objectiveId : undefined);
    if (!objectiveId) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    await releaseRoutingSession(objectiveId);
    if (!res.destroyed) ctx.host.http.writeJson(res, 200, { ok: true });
    return true;
  }, [{ method: "POST", path: "", summary: "Discard one objective's routing judgment session.", category: "Models", gate: "origin-write", transport: "http" }]);
  const resolveClaudeExecutable = ctx.resolveClaudeExecutable;
  // Claude alias가 가리키는 버전은 Console이 띄우는 그 CLI가 정한다. 필요한 순간에만 묻는다.
  const claudeNativeListeners = new Set<() => void>();
  const claudeNativeModels = resolveClaudeExecutable
    ? createClaudeNativeModelSync({
      resolveExecutable: resolveClaudeExecutable,
      // 질의 자식도 Console 소유 그룹에서 띄운다 — Console이 끝나면 함께 끝난다.
      readSupportedModels: (executable) => readClaudeSupportedModels({ ...(executable === undefined ? {} : { executablePath: executable }), spawnProcess: ctx.spawnAgentProcess }),
      onChanged: () => { for (const listener of claudeNativeListeners) listener(); },
    })
    : undefined;
  /** CLI가 알려 준 Claude 별칭 표로 카탈로그가 바뀐 직후 울린다. */
  const onClaudeNativeModelsChanged = (listener: () => void): (() => void) => {
    claudeNativeListeners.add(listener);
    return () => { claudeNativeListeners.delete(listener); };
  };
  const ensureClaudeNativeModels = claudeNativeModels?.ensure;
  ctx.host.lifecycle.registerCleanup(ctx.host.events.registerSseChannel(CLI_RUNTIMES_CHANGED_CHANNEL));
  const cliRuntimes = createCliRuntimeRoutes({
    basePath: ctx.basePath, platform: process.platform, arch: process.arch, env: process.env, request: fetch,
    http: ctx.host.http, security: ctx.host.security, events: ctx.host.events, isLocalCliRequest: ctx.isLocalCliRequest,
    processes: { spawnOwned: ctx.spawnCliAuthProcess }, readUserPaths: ctx.readUserPaths,
    onRuntimesChanged(id) {
      homes.invalidate(id);
      if (id !== "antigravity") quota.expire(id);
      if (id === "claude") void claudeNativeModels?.refresh().catch(() => undefined);
      notify();
      // startConsoleExecution이 modelRoster.notify도 이 리스너 목록에 등록한다.
      for (const listener of providerStatusListeners) listener();
    },
  });
  ctx.host.lifecycle.registerCleanup(cliRuntimes.dispose);
  ctx.registerRouter("models/cli-runtimes", cliRuntimes.handler, [
    { method: "GET", path: "", summary: "Check installed CLI runtimes and available versions.", category: "Models", gate: "origin-write", transport: "http" },
    { method: "POST", path: "/action", summary: "Install or update a CLI runtime locally.", category: "Models", gate: "origin-write", transport: "http" },
  ]);
  const subscribeProviderStatus = (listener: () => void): (() => void) => {
    providerStatusListeners.add(listener);
    // 구독보다 먼저 끝난 기동 조회를 놓치지 않는다. 아직 캐시가 없으면 조회가 끝나는 알림이 이어 부른다.
    if (quota.peekSummary()) listener();
    return () => { providerStatusListeners.delete(listener); };
  };
  // 대화 화면이 쿼터를 부르기 전에는 로그인 상태가 비어 메뉴가 전체 카탈로그로 열린다.
  // 자격 확인은 조회 함수가 로컬에서 끝내고, 로그인이 있을 때만 사용량 호출로 이어진다.
  void quota.getSummary().catch(() => undefined);
  return {
    store: modelSettingsStore,
    ensureClaudeNativeModels,
    onClaudeNativeModelsChanged,
    readProviderStatuses,
    subscribeProviderStatus,
    readCandidates,
    readEnabledModels,
    /** 실행·판정이 공급자별 격리 홈과 계정을 고르는 자리. 호스트가 실행 런타임에 같은 인스턴스를 넘긴다. */
    homes,
    /** Anthropic 키로 돈 Claude 실행의 비용(USD)을 지출 원장에 더한다. */
    recordAnthropicCost,
  };
}
