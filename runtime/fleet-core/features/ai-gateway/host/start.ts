import { CLI_AUTH_CHANGED_CHANNEL, type CliAuthState } from "@fleet-console/protocol/features/ai-gateway/shared/oauth";
import { createCliAuth, cliAvailability } from "./cli-auth.js";
import type { ProviderDto } from "@fleet-console/protocol/features/ai-gateway/shared/quota";
import type { QuotaSettingsHost } from "../../quota/host/storage.js";
import type { ServerOriginPort } from "@fleet-console/infra/http/host-ports";
import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { CleanupPort } from "@fleet-console/infra/http/host-ports";
import type { WorkspacePaths } from "../../workspace/host/path-port.js";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import path from "node:path";
import { bundledClaudeExecutablePath, readClaudeSupportedModels } from "@fleet-console/agent-runtime/claude";
import {
  DEFAULT_WIRE_LOG_MAX_BYTES,
  DEFAULT_WIRE_TOOL_INPUT_LOG_MAX_BYTES,
  catalogModelRuntime,
  createClaudeNativeModelSync,
  createQuotaLastGoodStore,
  createQuotaService,
  createAnthropicSpendLedger,
  createGeminiSpendLedger,
  createCodexOAuth,
  createCodexTurnBinder,
  createAiGatewayQuotaCollectors,
  parseGatewayQuotaSnapshot,
  GATEWAY_PROVIDERS,
  isRuntimeGatewayProvider,
  GatewayRoutingDistribution,
  buildGatewayCandidates,
  buildGatewayEnabledModels,
  decideGatewayRoutingBatch,
  NoEnabledGatewayModelsError,
  resolveAiGatewaySelection,
  createAiGatewaySettingsStore,
  createProviderAuthService,
  defaultCredentialDeps,
  DEFAULT_ROSTER_SEED_MODEL_IDS,
  ANTHROPIC_AUTH_PROVIDER_ID,
  GEMINI_AUTH_PROVIDER_ID,
  setWireLogTarget,
  wireLogEnabled,
  type AiGatewayStoredSettings,
  type CatalogModelRuntime,
  type GatewayAssignmentExposure,
  type ProviderStatusMap,
} from "@fleet-console/ai-gateway";
import type { ApiCatalogEntry } from "@fleet-console/infra/http/catalog";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
interface GatewayStartContext {
  readonly basePath: string;
  readonly dataDir: string;
  readonly host: {
    readonly paths: Pick<WorkspacePaths, "consoleDataDir" | "fleetDataDir">;
    readonly lifecycle: Pick<CleanupPort, "registerCleanup">;
    readonly http: Pick<HttpPort, "readJsonBody" | "writeJson">;
    readonly security: Pick<HttpSecurityPort, "isTerminalAuthorized">;
    readonly server: Pick<ServerOriginPort, "origin">;
    readonly storage: Pick<QuotaSettingsHost, "read">;
    readonly events: Pick<import("@fleet-console/infra/http/host-ports").EventPort, "registerSseChannel" | "publish">;
  };
  registerRouter(path: string, handler: RouteHandler, catalog?: ApiCatalogEntry | readonly ApiCatalogEntry[]): void;
  /**
   * The Claude Code executable Console launches. Claude alias entries resolve against this
   * installation; absent leaves them unresolved and native alias relays are refused.
   */
  readonly resolveClaudeExecutable?: () => Promise<string | undefined>;
  /** Console's owned-process port. The Claude CLI queried for supported models must be a child the Console's deadline ends. */
  readonly spawnAgentProcess: ClaudeProcessSpawner;
  readonly spawnCliAuthProcess: ClaudeProcessSpawner;
  readonly readAntigravityQuota: () => ProviderDto;
  readonly isLocalCliRequest: (req: import("node:http").IncomingMessage) => boolean;
  readonly resolveAgy: () => Promise<import("@fleet-console/agent-runtime/antigravity").AgyExecutable | undefined>;
  /** 각 모델 런타임 CLI(`claude`, `antigravity`)의 설치 여부. 없으면 런타임 필터 없이 노출한다. */
  readonly readRuntimeAvailability?: () => Promise<Readonly<Record<CatalogModelRuntime, boolean>>>;
  readonly syncAntigravityAuth: (signedIn: boolean) => Promise<void>;
  readonly openAntigravity: OpenAntigravityJudge;
}
import { chooseRoutingModels, parseRoutingAssignRequest, releaseAllRoutingSessions, releaseRoutingSession, routingAssignmentSignal, routingObjectiveId, type OpenAntigravityJudge } from "./routing-model.js";
import { registerAiGatewayRoutes } from "./routes.js";
import { registerTerminalModelAuthRoutes } from "./model-auth-routes.js";
import { registerConsoleOAuthRoutes } from "./oauth-routes.js";

/** 호출 전 판정과 첫 자식 요청 사이의 시한. 두 고지는 같은 밀리초대에 도착한다(0.3.322 실측). */

function applyWireLog(ctx: GatewayStartContext, stored: boolean | undefined): void {
  setWireLogTarget(stored === undefined
    ? undefined
    : stored
      ? {
        path: path.join(ctx.dataDir, "ai-gateway", "wire-log.jsonl"),
        maxBytes: DEFAULT_WIRE_LOG_MAX_BYTES,
        toolInputs: {
          path: path.join(ctx.dataDir, "ai-gateway", "wire-tool-inputs.jsonl"),
          maxBytes: DEFAULT_WIRE_TOOL_INPUT_LOG_MAX_BYTES,
        },
      }
      : null);
}

function createWireLogRuntime(ctx: GatewayStartContext) {
  return {
    enabled: wireLogEnabled,
    apply: (stored: boolean | undefined) => applyWireLog(ctx, stored),
  };
}

function applyStoredWireLog(ctx: GatewayStartContext, read: () => AiGatewayStoredSettings): void {
  try {
    applyWireLog(ctx, read().wireLogEnabled);
  } catch {
    // 손상된 설정은 환경변수의 로깅 대상을 비활성화한 채 기동한다.
    applyWireLog(ctx, false);
  }
}

export function startAiGateway(ctx: GatewayStartContext) {
  // 선별과 자격증명은 이 Console 인스턴스의 슬롯에 산다. 호스트는 자리와 옛 자리만 알려 주고,
  // 저장 형태·검증·승계 판단은 core-ai-gateway가 소유한다.
  const authService = createProviderAuthService({
    dataDir: ctx.host.paths.consoleDataDir,
    legacyDirs: [ctx.host.paths.fleetDataDir],
  });
  // Apply the stored target before registering routes so no request can observe an uninitialized mode.
  const aiGatewayStore = createAiGatewaySettingsStore({
    dataDir: ctx.host.paths.consoleDataDir,
    // 바로 앞 자리인 Fleet 루트에서만 한 번 승계한다.
    legacyDirs: [ctx.host.paths.fleetDataDir],
  });
  // 모델 로스터 일회 이행(표식으로 멱등) — 키 부재면 Claude 항목을 써 넣고, Claude 없는 비어 있지 않은 목록에는 더한다.
  // 빈 배열·Claude가 이미 있는 목록은 그대로 둔다. 승계(legacyDirs)를 먼저 마친 뒤 판단한다.
  try {
    aiGatewayStore.seedModels(DEFAULT_ROSTER_SEED_MODEL_IDS);
  } catch {
    // 잠금 경합·승계 미결은 결론이 아니다 — 이번 기동은 빈 로스터(sonnet 폴백)로 서고 다음 기동이 다시 시도한다.
  }
  const wireLog = createWireLogRuntime(ctx);
  applyStoredWireLog(ctx, aiGatewayStore.read);
  ctx.host.lifecycle.registerCleanup(() => setWireLogTarget(undefined));
  ctx.host.lifecycle.registerCleanup(() => releaseAllRoutingSessions());
  registerTerminalModelAuthRoutes(ctx, {
    authService,
    // API 키 저장·삭제 직후 해당 공급자의 상태를 다시 읽어 메뉴·지출 카드가
    // 캐시 수명(5분)을 기다리지 않고 새 로그인 상태를 보게 한다.
    onChanged: (provider, signedIn) => {
      if (provider === "gemini") {
        if (signedIn) void quota.getSummary({ forceProvider: "gemini" }).catch(() => undefined);
        else quota.record("gemini", { status: "signed_out" });
        return;
      }
      if (provider === "anthropic") {
        if (signedIn) void quota.getSummary({ forceProvider: "anthropic" }).catch(() => undefined);
        else quota.record("anthropic", { status: "signed_out" });
      }
    },
  });
  /**
   * 공급자별 누적 배정 수. 이 Console 프로세스가 소유한다.
   *
   * 고정 목록의 머리만 집으면 같은 등급의 팬아웃이 전원 한 모델로 몰린다. 세션마다 따로
   * 세면 동시에 뜬 세션들이 저마다 처음인 줄 알고 같은 공급자를 고르므로, 한 자리에서 센다.
   */
  const providerLoad = new Map<string, number>();
  const distribution = new GatewayRoutingDistribution();
  // 저장된 연결 동의는 유지하되 공급자 조회와 캐시는 Gateway 한 인스턴스가 소유한다.
  const isConnected = async (provider: "claude") => {
    const settings = await ctx.host.storage.read();
    return settings !== null && typeof settings === "object"
      && (settings as Record<string, unknown>)[`${provider}Connected`] === true;
  };
  // 추론과 quota가 같은 인스턴스를 써야 갱신이 한 번으로 묶인다.
  const codex = createCodexOAuth({
    authService,
    cliCredentials: defaultCredentialDeps,
    onAccountsChanged: () => { void quota.syncCodexAccounts(true); },
  });
  ctx.host.lifecycle.registerCleanup(() => codex.dispose());
  registerConsoleOAuthRoutes(ctx, "codex", "Codex", codex);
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
  const claudeAuth = createCliAuth({
    provider: "claude", spawn: ctx.spawnCliAuthProcess, changed, notify, usageConnected: () => isConnected("claude"),
    resolve: async () => {
      const command = (await ctx.resolveClaudeExecutable?.()) ?? bundledClaudeExecutablePath();
      return command ? { command, prefixArgs: [] } : undefined;
    },
  });
  const agyAuth = createCliAuth({ provider: "antigravity", spawn: ctx.spawnCliAuthProcess, changed, notify, resolve: ctx.resolveAgy });
  ctx.host.lifecycle.registerCleanup(() => { claudeAuth.dispose(); agyAuth.dispose(); });
  registerConsoleOAuthRoutes(ctx, "claude", "Claude", claudeAuth);
  registerConsoleOAuthRoutes(ctx, "antigravity", "Antigravity", agyAuth);
  // Gemini 지출 원장 — 응답 usageMetadata 토큰 × 확인 단가를 누적하고,
  // 예산 상한과 마지막 402·429를 같은 파일에 둔다. 값이 바뀌면 사용량 캐시를 만료시켜 다음 조회가
  // 새 값을 읽는다. 원장은 upstream을 모르고, 이 자리는 원장의 계산을 모른다.
  let expireGeminiQuota: (() => void) | undefined;
  const geminiLedger = createGeminiSpendLedger({
    filePath: path.join(ctx.host.paths.consoleDataDir, "ai-gateway", "gemini-spend.json"),
    onChange: () => expireGeminiQuota?.(),
  });
  // Anthropic 지출 원장 — 응답 usage 토큰 × 단가를 누적하고, 예산 상한과 마지막 거절 사유를 싣는다. Gemini 원장과 같은 분업이고 같은 이유로 값이 바뀌면 사용량 캐시를 만료시킨다.
  let expireAnthropicQuota: (() => void) | undefined;
  const anthropicLedger = createAnthropicSpendLedger({
    filePath: path.join(ctx.host.paths.consoleDataDir, "ai-gateway", "anthropic-spend.json"),
    onChange: () => expireAnthropicQuota?.(),
  });
  const quota = createQuotaService({
    isClaudeConnected: () => isConnected("claude"),
    isClaudeSignedOut: () => cliAvailability(claudeAuth.peek())?.status === "signed_out",
    onProviderStatusChanged: () => {
      for (const listener of providerStatusListeners) listener();
    },
    ...createAiGatewayQuotaCollectors({ authService, codex }),
    // 마지막 성공 사용량. Console 슬롯(격리 실행이면 격리 루트) 아래. 키·토큰은 넣지 않는다.
    lastGoodStore: createQuotaLastGoodStore({
      filePath: path.join(ctx.host.paths.consoleDataDir, "ai-gateway", "quota-last-good.json"),
    }),
    // Gemini는 조회할 upstream 사용량 API가 없다. 키가 저장돼 있는지만 보고, 지출·예산·차단은
    // 원장이 답한다 — 키가 없으면 미로그인(signed_out)이고 지출도 싣지 않는다.
    fetchGemini: async () => {
      const apiKey = await authService.getApiKey(GEMINI_AUTH_PROVIDER_ID);
      if (apiKey === undefined || apiKey.trim().length === 0) return { status: "signed_out" };
      const at = Date.now();
      const reading = geminiLedger.read(at);
      return {
        status: "ok",
        fetchedAt: at,
        spend: reading.spend,
        ...(reading.block !== undefined ? { block: reading.block } : {}),
      };
    },
    // Anthropic도 크레딧 잔액을 읽을 API가 없다(2026-11-18 실측: 워크스페이스 키 401, 조직 범위 키 403). 키가
    // 저장돼 있는지만 보고, 지출·예산·거절·분당 한도는 원장이 답한다 — 키가 없으면 미로그인(signed_out)이라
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
  expireGeminiQuota = () => quota.expire("gemini");
  expireAnthropicQuota = () => quota.expire("anthropic");
  // 지출 예산 — Quota 패널의 카드가 지출 금액 옆에서 넣고 지운다. 저장(같은 금액 포함)과 삭제(`usd: null`)
  // 모두 누적 지출을 0으로 초기화한다. 저장 자리는 원장과 같은 파일이라 지출과 예산이 한 잠금 아래에서 함께 읽힌다.
  // Gemini와 Anthropic이 같은 모양의 라우트를 쓴다.
  const registerSpendBudgetRoute = (
    route: string,
    label: string,
    ledger: { setBudget(value: unknown): boolean; clearBudget(): void },
  ): void => {
    ctx.registerRouter(route, async ({ req, res }) => {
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
        ledger.clearBudget();
      } else if (!ledger.setBudget(usd)) {
        ctx.host.http.writeJson(res, 400, { error: "invalid_budget" }); return true;
      }
      ctx.host.http.writeJson(res, 200, { ok: true });
      return true;
    }, [{ method: "POST", path: "", summary: `Set or clear the ${label} spend budget.`, category: "Model Gateway", gate: "origin-write", transport: "http" }]);
  };
  registerSpendBudgetRoute("ai-gateway/quota/gemini-budget", "Gemini", geminiLedger);
  registerSpendBudgetRoute("ai-gateway/quota/anthropic-budget", "Anthropic", anthropicLedger);

  ctx.registerRouter("ai-gateway/quota", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    const url = new URL(req.url ?? "/", "http://localhost");
    const provider = url.searchParams.get("forceProvider");
    // 자기 런타임으로 도는 공급자(Antigravity)는 사용량을 읽지 않으므로 강제 갱신 대상도 아니다.
    if (provider !== null && (!GATEWAY_PROVIDERS.includes(provider as typeof GATEWAY_PROVIDERS[number])
      || isRuntimeGatewayProvider(provider as typeof GATEWAY_PROVIDERS[number]))) {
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
      await quota.syncCodexAccounts();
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
      ...(provider === null ? {} : { forceProvider: provider as Exclude<typeof GATEWAY_PROVIDERS[number], "antigravity"> }),
    });
    ctx.host.http.writeJson(res, 200, view(summary));
    return true;
  }, [{ method: "GET", path: "", summary: "Read or explicitly refresh the shared Gateway quota cache.", category: "Model Gateway", gate: "origin-write", transport: "http" }]);
  function currentExposure(runtimes?: Readonly<Record<CatalogModelRuntime, boolean>>): GatewayAssignmentExposure {
    const settings = aiGatewayStore.read();
    const selection = resolveAiGatewaySelection(settings);
    const delegationModels = runtimes
      ? selection.delegationModels.filter((model) => runtimes[catalogModelRuntime(model.id)] !== false)
      : selection.delegationModels;
    // 후보·판단 입력·배정 직전 재확인이 같은 캐시를 읽는다. agy 갱신은 Quota 호스트만 한다.
    const summary = quota.peekSummary();
    const allowance = parseGatewayQuotaSnapshot({
      providers: {
        ...summary?.providers,
        claude: cliAvailability(claudeAuth.peek(), summary?.providers.claude),
        antigravity: cliAvailability(agyAuth.peek(), ctx.readAntigravityQuota()),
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
      claude: cliAvailability(claudeAuth.peek(), summary?.providers.claude)?.status,
      antigravity: cliAvailability(agyAuth.peek(), ctx.readAntigravityQuota())?.status,
      codex: summary?.providers.codex.status,
      // Gemini 키의 유무가 모델 메뉴와 설정의 로그인 표시를 가른다.
      gemini: summary?.providers.gemini.status,
      // Anthropic 키의 유무가 크레딧 모델의 메뉴 노출을 가른다.
      anthropic: summary?.providers.anthropic.status,
    } satisfies ProviderStatusMap;
  };
  /** 설정 카드의 코드 규칙 후보. 갱신은 비동기로, 응답은 현재 캐시와 설치 런타임으로 낸다. */
  const readCandidates = async () => {
    void quota.getSummary().catch(() => undefined);
    const runtimes = await ctx.readRuntimeAvailability?.();
    return buildGatewayCandidates(currentExposure(runtimes));
  };
  ctx.registerRouter("ai-gateway/candidates", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    ctx.host.http.writeJson(res, 200, await readCandidates());
    return true;
  }, [{ method: "GET", path: "", summary: "Read eligible candidate models ordered by quota headroom.", category: "Model Gateway", gate: "origin-write", transport: "http" }]);
  /** `enabled-models` 라우트와 `fleet-ai-gateway` models 도구가 같은 본문을 읽는다. 로그인 상태와 런타임 CLI 설치가 목록을 가른다. */
  const readEnabledModels = async () => {
    void quota.getSummary().catch(() => undefined);
    const runtimes = await ctx.readRuntimeAvailability?.();
    return buildGatewayEnabledModels(currentExposure(runtimes));
  };
  ctx.registerRouter("ai-gateway/enabled-models", async ({ req, res }) => {
    if (req.method !== "GET") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    ctx.host.http.writeJson(res, 200, await readEnabledModels());
    return true;
  }, [{ method: "GET", path: "", summary: "Read enabled models in settings order, without quota pressure.", category: "Model Gateway", gate: "origin-write", transport: "http" }]);
  ctx.registerRouter("ai-gateway/routing-assign", async ({ req, res }) => {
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
      const decisions = await decideGatewayRoutingBatch(input.items, currentExposure(runtimes), {
        choose: (question, signal) => chooseRoutingModels({
          ...question, ...(signal ? { signal } : {}), objectiveId: input.objectiveId, judge: input.judge,
          codexTurns,
          baseUrl: `${ctx.host.server.origin()}${ctx.basePath}/ai-gateway`,
          spawnProcess: ctx.spawnAgentProcess, readProviderStatuses, openAntigravity: ctx.openAntigravity,
          ...(ctx.resolveClaudeExecutable ? { resolveExecutable: ctx.resolveClaudeExecutable } : {}),
        }),
        ...(input.commander ? { commanderAssignment: input.commander } : {}),
        refreshExposure: () => currentExposure(runtimes), signal: assignmentSignal,
      });
      assignmentSignal.throwIfAborted();
      if (!res.destroyed) ctx.host.http.writeJson(res, 200, { decisions });
    } catch (error) {
      if (res.destroyed || controller.signal.aborted) return true;
      if (assignmentSignal.aborted) ctx.host.http.writeJson(res, 409, { error: "routing_session_disposed" });
      else if (error instanceof NoEnabledGatewayModelsError) ctx.host.http.writeJson(res, 409, { error: "no_enabled_models" });
      else throw error;
    } finally { res.off("close", abort); }
    return true;
  }, [{ method: "POST", path: "", summary: "Route tasks with the commodore judge, then deterministic fallbacks.", category: "Model Gateway", gate: "origin-write", transport: "http" }]);
  ctx.registerRouter("ai-gateway/routing-session/dispose", async ({ req, res }) => {
    if (req.method !== "POST") { ctx.host.http.writeJson(res, 405, { error: "method_not_allowed" }); return true; }
    if (!ctx.host.security.isTerminalAuthorized(req)) { ctx.host.http.writeJson(res, 401, { error: "unauthorized" }); return true; }
    if (!req.headers["content-type"]?.includes("application/json")) { ctx.host.http.writeJson(res, 415, { error: "json_required" }); return true; }
    const body = await ctx.host.http.readJsonBody<unknown>(req);
    const objectiveId = routingObjectiveId(body && typeof body === "object" ? (body as { objectiveId?: unknown }).objectiveId : undefined);
    if (!objectiveId) { ctx.host.http.writeJson(res, 400, { error: "invalid_request" }); return true; }
    await releaseRoutingSession(objectiveId);
    if (!res.destroyed) ctx.host.http.writeJson(res, 200, { ok: true });
    return true;
  }, [{ method: "POST", path: "", summary: "Discard one objective's routing judgment session.", category: "Model Gateway", gate: "origin-write", transport: "http" }]);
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
  const subscribeProviderStatus = (listener: () => void): (() => void) => {
    providerStatusListeners.add(listener);
    // 구독보다 먼저 끝난 기동 조회를 놓치지 않는다. 아직 캐시가 없으면 조회가 끝나는 알림이 이어 부른다.
    if (quota.peekSummary()) listener();
    return () => { providerStatusListeners.delete(listener); };
  };
  // 대화 화면이 쿼터를 부르기 전에는 로그인 상태가 비어 메뉴가 전체 카탈로그로 열린다.
  // 자격 확인은 조회 함수가 로컬에서 끝내고, 로그인이 있을 때만 사용량 호출로 이어진다.
  void quota.getSummary().catch(() => undefined);
  const codexTurns = createCodexTurnBinder({
    readSelectedPin: codex.readSelectedPin,
    readSubscription: codex.readSubscription,
  });
  ctx.host.lifecycle.registerCleanup(() => { codexTurns.dispose(); });
  registerAiGatewayRoutes(ctx, {
    ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}),
    readAiGatewaySettings: aiGatewayStore.read,
    readProviderStatuses,
    readAuth: codex.readSubscription,
    resolveCodexAuth: codexTurns.resolveAuth,
    readGeminiApiKey: () => authService.getApiKey(GEMINI_AUTH_PROVIDER_ID),
    readAnthropicApiKey: () => authService.getApiKey(ANTHROPIC_AUTH_PROVIDER_ID),
    // Anthropic 턴이 끝나거나 크레딧·한도로 거절될 때, 그리고 응답 헤더를 볼 때마다 부르는 지출 원장.
    anthropicUsage: anthropicLedger,
    // Gemini 턴이 끝나거나 402·429로 거절될 때 업스트림이 부르는 지출 원장.
    geminiUsage: geminiLedger,
  });
  return {
    store: aiGatewayStore,
    wireLog,
    ensureClaudeNativeModels,
    onClaudeNativeModelsChanged,
    readProviderStatuses,
    subscribeProviderStatus,
    readCandidates,
    readEnabledModels,
    codexTurns,
  };
}

