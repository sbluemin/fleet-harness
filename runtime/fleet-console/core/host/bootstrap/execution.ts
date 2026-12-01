import { startAiGateway } from "../../../features/ai-gateway/host/start.js";
import type { RuntimePort } from "@fleet-console/agent-runtime/canonical";
import { createAntigravityModels, type AntigravityCatalogueSource, type AntigravityModels } from "../../../features/ai-gateway/host/antigravity-models.js";
import { createObjectiveRuntimeMcpBinder } from "../../../features/execution/host/agent/objective-runtime-mcp.js";

/** Console이 제어 보유자 변화를 알리는 채널. 이름은 core/host/access-control-contract.ts와 한 벌이다. */
const CONTROL_HOLDER_EVENT_CHANNEL = "control:holder";

import type { ConsoleRuntimeContext } from "../../../features/execution/host/context.js";
import { registerWsHandler } from "../../../features/execution/host/context.js";

import { AI_GATEWAY_ROUTE_SEGMENT } from "../../../features/ai-gateway/host/routes.js";
import { createModelRosterHost, registerModelRosterRoutes } from "../../../features/ai-gateway/host/model-roster.js";
import { registerExperimentRoutes } from "../../../features/execution/host/agent/experiments-routes.js";
import { registerAgentRoutes, type ComposeObjectiveRuntime } from "../../../features/execution/host/agent/routes.js";
import { registerStandaloneCliRoutes } from "../../../features/execution/host/standalone-cli/routes.js";
import { createAgentCliPathStore, resolveAgentCliBinary } from "../../../features/execution/host/agent/agent-cli-paths.js";
import { probeClaudeAuth } from "../../../features/execution/host/agent/claude-auth-status.js";
import { createTerminalRuntime } from "../../../features/execution/host/terminal/index.js";
import { registerTerminalSettingsRoutes } from "../../../features/settings/host/execution-settings-routes.js";
import type { CommodoreSystemPromptService } from "../../../features/settings/host/agent-options.js";
import type { StandaloneCliPlugin } from "../../../features/execution/host/standalone-cli/global-plugins.js";

export const CORE_AGENT_SENSITIVE_FIELDS = ["cwd", "canonicalCwd", "providerTitle", "transcriptPath", "token", "ticket", "prompt", "persona", "toolAllowlist"] as const;
const OBJECTIVE_DELETED_EVENT_CHANNEL = "objective:deleted";

export async function startConsoleExecution(
  ctx: ConsoleRuntimeContext,
  organize: import("../../../features/execution/host/agent/routes.js").AgentOrganizeActions,
  quotaStorage: import("../../../features/quota/host/storage.js").QuotaSettingsHost,
  commodoreLaunch: {
    readonly commodoreSystemPrompts: CommodoreSystemPromptService;
    readonly commodorePluginDirs?: (commodoreId: string) => readonly string[];
    readonly commodorePluginEnv?: (commodoreId: string) => Readonly<Record<string, string>>;
    readonly commodoreAutoMemoryEnabled?: (commodoreId: string) => boolean;
    /** 사람이 전역으로 설치한 플러그인 — 독립 CLI(Claude Code)가 런치마다 읽는다. */
    readonly globalPlugins?: () => readonly StandaloneCliPlugin[];
  },
  objectiveAntigravity?: AntigravityCatalogueSource & {
    readonly runtime: RuntimePort;
    readonly compose?: ComposeObjectiveRuntime;
  },
) {
  const acp = objectiveAntigravity?.runtime.id === "antigravity" ? objectiveAntigravity : undefined;
  const { commodoreSystemPrompts, commodorePluginDirs, commodorePluginEnv, commodoreAutoMemoryEnabled, globalPlugins } = commodoreLaunch;
  const agentCliPaths = createAgentCliPathStore(ctx.dataDir);
  // 런치·채팅·플러그인 에이전트가 같은 실행 파일을 쓰도록 한 자리에서 푼다. Windows cmd shim은 SDK가 직접 못 띄운다.
  const resolveClaudeExecutable = async (): Promise<string | undefined> => {
    const resolution = resolveAgentCliBinary({ cliCommand: "claude", env: process.env, userPaths: (await agentCliPaths.read()).paths });
    return resolution.resolved && resolution.resolved.prefixArgs.length === 0 ? resolution.resolved.bin : undefined;
  };
  /**
   * 사령관 채팅의 CLI 문 — 세션을 여는 바로 그 실행 파일과 같은 자식 환경에서 `claude auth status --json`을 읽는다.
   * 자격 증명은 읽기만 한다. 판정 자체를 읽지 못하면 `ready`다(근거 없이 보내기를 막지 않는다).
   */
  const readCliStatus = async (): Promise<{ readonly status: "missing" | "signedout" | "ready" }> => {
    const executable = await resolveClaudeExecutable();
    if (!executable) return { status: "missing" };
    return { status: await probeClaudeAuth(executable) };
  };
  /**
   * 지휘관(Objective) 채팅의 CLI 문 — 지휘관 채팅 자식처럼 상속된 공유 Claude 홈을 그대로 두고 읽기 전용으로 확인한다.
   * Linux/WSL처럼 `.credentials.json`에 로그인을 두는 환경에서도 빈 임시 홈으로 오판하지 않고, macOS에서도 홈 경로를
   * 명시로 세워 keychain 항목이 갈리는 일이 없다.
   */
  const readAgentCliStatus = async (): Promise<{ readonly status: "missing" | "signedout" | "ready" }> => {
    const executable = await resolveClaudeExecutable();
    if (!executable) return { status: "missing" };
    return { status: await probeClaudeAuth(executable, { home: "shared" }) };
  };
  let antigravityModels: AntigravityModels | undefined;
  const { store: aiGatewayStore, wireLog, ensureClaudeNativeModels, onClaudeNativeModelsChanged, readProviderStatuses, subscribeProviderStatus, readEnabledModels } = startAiGateway({
    ...ctx,
    host: { ...ctx.host, storage: quotaStorage },
    // Claude alias의 버전은 런치가 쓰는 바로 그 실행 파일에게 묻는다.
    resolveClaudeExecutable,
    ...(acp ? { readAntigravityRoutingModels: () => antigravityModels?.read() ?? [] } : {}),
  });
  // 모든 모델 선택지가 읽는 로스터 — 같은 Gateway 설정 파일의 투영이다. 저장 직후 열린 화면 전부에 다시 읽으라고 알린다.
  // Claude 별칭의 버전 이름도 같은 CLI 표에서 온다. 표가 바뀌면(어느 경로가 물었든) 열린 화면이 다시 읽는다.
  const models = createModelRosterHost({
    readProviderStatuses, readGatewaySettings: aiGatewayStore.read,
    readAntigravityModels: () => antigravityModels?.read() ?? [],
    ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}),
  });
  const modelRoster = registerModelRosterRoutes(ctx, models);
  const antigravity = createAntigravityModels(acp, aiGatewayStore, modelRoster.notify);
  antigravityModels = antigravity;
  ctx.host.lifecycle.registerCleanup(onClaudeNativeModelsChanged(modelRoster.notify));
  ctx.host.lifecycle.registerCleanup(subscribeProviderStatus(modelRoster.notify));
  registerTerminalSettingsRoutes(ctx, {
    commodoreSystemPrompts,
    aiGatewayStore,
    readProviderStatuses,
    ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}),
    wireLogRuntime: wireLog,
    onAiGatewayChanged: modelRoster.notify,
    antigravityModels: antigravity,
  });
  // Restore cached metadata without a provider process before restoring schedulable work.
  await antigravity.restore();
  const runtime = createTerminalRuntime(ctx);
  registerWsHandler(ctx, "/", runtime.handleUpgrade, { method: "GET", path: "", summary: "Open the Terminal WebSocket transport.", category: "Console Execution", gate: "one-use-ticket", transport: "websocket" });
  ctx.host.lifecycle.registerCleanup(() => runtime.stop());
  const unsubscribeDelete = ctx.host.events.subscribe(OBJECTIVE_DELETED_EVENT_CHANNEL, (payload) => {
    if (!isObjectiveDeletedEvent(payload) || payload.pluginId !== null) return;
    runtime.terminate(payload.objectiveId);
    // 브라우저 컨텍스트(탭·쿠키)도 Objective 과 함께 사라진다 — 남겨 두면 엔진이 유휴 종료에 닿지 못한다.
    ctx.host.browserMcp?.revokeObjective(payload.objectiveId);
    // 닫힌 Objective 이 띄운 허용 요청은 답할 자리가 없다 — 붙잡힌 호출을 푼다.
    ctx.host.useRequests?.settle(payload.objectiveId);
  });
  ctx.host.lifecycle.registerCleanup(unsubscribeDelete);
  /**
   * 제어 보유자가 바뀌면 이미 붙어 있는 터미널 소켓도 등급을 다시 받아야 한다. 티켓 발급
   * 시점의 판정만으로는 그때 이미 열려 있던 터미널이 옛 등급 그대로 남아, 회수한 뒤에도
   * 읽기 전용에 갇히거나 넘긴 뒤에도 계속 입력이 간다.
   */
  const unsubscribeControl = ctx.host.events.subscribe(CONTROL_HOLDER_EVENT_CHANNEL, () => { runtime.renegotiateSockets(); });
  ctx.host.lifecycle.registerCleanup(unsubscribeControl);
  registerExperimentRoutes(ctx);
  const aiGatewayRoutePath = `${ctx.basePath}/${AI_GATEWAY_ROUTE_SEGMENT}`;
  // 사령관·지휘관과 무관한 독립 CLI(Ctrl+₩). Gateway 주소와 사람이 전역으로 설치한 플러그인만 받고, Fleet MCP·사령관별 플러그인·훅
  // 자격은 받지 않는다.
  registerStandaloneCliRoutes(ctx, runtime, {
    aiGateway: { routePath: aiGatewayRoutePath, origin: () => ctx.host.server.origin() },
    ...(globalPlugins ? { globalPlugins } : {}),
    readAgentCliPaths: async () => (await agentCliPaths.read()).paths,
    readAiGatewaySettings: aiGatewayStore.read,
    readProviderStatuses,
  });
  const agent = await registerAgentRoutes(ctx, runtime, {
    organize,
    agentOptionsService: ctx.agentOptions,
    ...(acp ? {
      antigravityRuntime: acp.runtime, resolveAntigravityModel: antigravity.resolve,
      bindObjectiveRuntimeMcp: createObjectiveRuntimeMcpBinder(),
      ...(acp.compose ? { composeObjectiveRuntime: acp.compose } : {}),
    } : {}),
    commodoreSystemPrompts,
    ...(commodorePluginDirs ? { commodorePluginDirs } : {}),
    ...(commodorePluginEnv ? { commodorePluginEnv } : {}),
    ...(commodoreAutoMemoryEnabled ? { commodoreAutoMemoryEnabled } : {}),
    readAiGatewaySettings: aiGatewayStore.read,
    readProviderStatuses,
    readCliStatus: readAgentCliStatus,
    // 지휘관 채팅은 사령관과 같은 별칭 고정을 쓴다.
    ...(models.pinClaudeVersion ? { pinClaudeVersion: models.pinClaudeVersion } : {}),
    aiGateway: {
      routePath: aiGatewayRoutePath,
      origin: () => ctx.host.server.origin(),
    },
    // 턴이 멈추면(정상·중단 모두) 에이전트 사용 표식을 내린다. Computer Use 는 기기 소유도 함께 놓는다 — 표식만
    // 내리고 잡고 있으면 공유 화면이 조용히 살아 있는 셈이다. 세 호출 모두 멱등이라 겹쳐 불려도 된다.
    // 자식 세션은 루트의 사용 컨텍스트를 함께 쓴다 — 한 참가자의 턴 종료는 그 참가자의 호출·세션만 닫고, 브라우저 표식·기기는
    // 마지막 참가자가 빠질 때 내려간다(각 호스트가 참가자 수를 센다). 붙잡힌 요청을 그 묶음에서 걷을 때인지는 `turnGrantEnds` 가 정한다.
    onTurnSettled: (objectiveId) => {
      const scope = ctx.host.useContext?.resolve(objectiveId) ?? { contextId: objectiveId, participantId: objectiveId };
      ctx.host.useRequests?.leave(scope.contextId, scope.participantId);
      if (!ctx.host.useContext || ctx.host.useContext.turnGrantEnds(scope.contextId, scope.participantId)) ctx.host.useRequests?.settle(scope.contextId);
      ctx.host.browserMcp?.endAgentSession(objectiveId);
      ctx.host.computerUseMcp?.endParticipant(objectiveId);
    },
  });
  return {
    launchKinds: agent.launchKinds,
    attachmentsForPlugin: agent.attachmentsForPlugin,
    /** 설치된 Claude Code 실행 파일. 풀 수 없으면 `undefined`다. 플러그인 에이전트가 SDK 동봉본 대신 이것을 쓴다. */
    resolveClaudeExecutable,
    /** 사령관 채팅이 답할 수 있는가 — 사령관이 쓰는 리졸버·자식 환경으로 읽기 전용 판정한다. */
    readCliStatus,
    /** Gateway의 compact 정책. 플러그인 에이전트가 Gateway 모델 세션의 문맥을 실제 공급자 창으로 되돌릴 때 읽는다. */
    readGatewayCompactCeiling: () => aiGatewayStore.read().compactCeiling ?? null,
    /** Gateway 저장 설정. 플러그인 로스터 포트가 사람이 켠 모델 목록을 실행 쪽과 같은 파일에서 읽는다. */
    readGatewaySettings: aiGatewayStore.read,
    /** 설치된 Claude Code가 별칭을 푸는 버전 조회. 플러그인 로스터 포트의 별칭 고정이 쓴다. */
    ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}),
    /** 플러그인 로스터가 실행 쪽과 같은 로그인 판정을 쓰도록 넘긴다. 캐시가 비면 미상(전체 노출)이다. */
    readProviderStatuses,
    /** Gateway `enabled-models` 본문. 사령관·지휘관의 `fleet-ai-gateway` 도구가 읽는다. */
    readGatewayEnabledModels: readEnabledModels,
    /** 첨부 보관소의 지난 실행 잔재 회수. 부트스트랩이 runtime lock을 쓴 직후에만 부른다. */
    reclaimAttachmentLeftovers: agent.reclaimAttachmentLeftovers,
    actions: agent.actions,
    listSessions: agent.listSessions,
    subscribeSessionChanged: agent.subscribeSessionChanged,
    stopForArchive: async (objectiveRecord: import("../../../features/objectives/shared/records/types.js").ObjectiveRecord, preserveState = true) => {
      runtime.invalidateTicketsForSession(objectiveRecord.id);
      {
        await agent.stopForArchive(objectiveRecord.id);
        if (!preserveState && !await runtime.awaitWriterExit(objectiveRecord.id, 10_000)) throw new Error("archive_stop_failed");
      }
      await ctx.host.browserMcp?.revokeObjective(objectiveRecord.id);
      ctx.host.computerUseMcp?.revokeObjective(objectiveRecord.id);
      ctx.host.useRequests?.settle(objectiveRecord.id);
    },
    purgeObjective: (objectiveId: string) => {
      agent.purgeObjective(objectiveId);
    },
  };
}

function isObjectiveDeletedEvent(value: unknown): value is { readonly objectiveId: string; readonly pluginId: string | null } {
  if (!value || typeof value !== "object") return false;
  const event = value as { readonly objectiveId?: unknown; readonly pluginId?: unknown };
  return typeof event.objectiveId === "string" && event.pluginId === null;
}
