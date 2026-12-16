import { locateCodexExecutable } from "@fleet-console/agent-runtime/codex";
import { findCatalogModel, resolveModelPoolSelection } from "@fleet-console/models";
import type { ChatHistoryStore } from "../../../features/execution/host/agent/chat-history/index.js";
import type { ProviderDto } from "@fleet-console/protocol/features/models/shared/quota";
import { startModelPool } from "../../../features/models/host/start.js";

import type { ConsoleRuntimeContext } from "../../../features/execution/host/context.js";
import { registerWsHandler } from "../../../features/execution/host/context.js";

import { createModelRosterHost, registerModelRosterRoutes } from "../../../features/models/host/model-roster.js";
import { registerExperimentRoutes } from "../../../features/execution/host/agent/experiments-routes.js";
import { registerAgentRoutes } from "../../../features/execution/host/agent/routes.js";
import { createAgentCliPathStore, resolveAgentCliBinary } from "../../../features/execution/host/agent/agent-cli-paths.js";
import type { CommodoreCliStatusView } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { stdioRuntimeHost, locateAgy, openAgentRuntime, runtimeProvider, type RuntimeHosts } from "../../../features/execution/host/agent/runtime-port.js";
import { createAgentChatTransport } from "../../../features/execution/host/agent/chat-transport.js";
import { registerTerminalSettingsRoutes } from "../../../features/settings/host/execution-settings-routes.js";
import type { CommodoreAgentSettings } from "../../../features/settings/host/agent-options.js";

export const CORE_AGENT_SENSITIVE_FIELDS = ["cwd", "canonicalCwd", "providerTitle", "transcriptPath", "token", "ticket", "prompt", "persona", "toolAllowlist"] as const;
const OBJECTIVE_DELETED_EVENT_CHANNEL = "objective:deleted";

export async function startConsoleExecution(
  ctx: ConsoleRuntimeContext,
  organize: import("../../../features/execution/host/agent/routes.js").AgentOrganizeActions,
  quota: {
    readonly storage: import("../../../features/quota/host/storage.js").QuotaSettingsHost;
    readonly readAntigravityQuota: () => ProviderDto;
    readonly spawnCliAuthProcess: import("@fleet-console/agent-runtime/claude").ClaudeProcessSpawner;
    readonly isLocalCliRequest: (req: import("node:http").IncomingMessage) => boolean;
    readonly resolveAgy: () => Promise<import("@fleet-console/agent-runtime/antigravity").AgyExecutable | undefined>;
    readonly syncAntigravityAuth: (signedIn: boolean) => Promise<void>;
  },
  commodoreLaunch: {
    readonly commodoreAgentSettings: CommodoreAgentSettings;
    readonly chatHistory: ChatHistoryStore;
    readonly pluginHomes: NonNullable<RuntimeHosts["pluginHomes"]>;
    readonly syncPlugins: (provider: "codex" | "antigravity", home: string) => Promise<void>;
    readonly commodorePluginDirs?: (commodoreId: string) => readonly string[];
    readonly commodorePluginEnv?: (commodoreId: string) => Readonly<Record<string, string>>;
    readonly commodoreAutoMemoryEnabled?: (commodoreId: string) => boolean;
  },
) {
  const { commodoreAgentSettings, commodorePluginDirs, commodorePluginEnv, commodoreAutoMemoryEnabled } = commodoreLaunch;
  const agentCliPaths = createAgentCliPathStore(ctx.dataDir);
  // 런치·채팅·플러그인 에이전트가 같은 실행 파일을 쓰도록 한 자리에서 푼다. Windows cmd shim은 SDK가 직접 못 띄운다.
  const resolveClaudeExecutable = async (): Promise<string | undefined> => {
    const resolution = resolveAgentCliBinary({ cliCommand: "claude", env: process.env, userPaths: (await agentCliPaths.read()).paths });
    return resolution.resolved && resolution.resolved.prefixArgs.length === 0 ? resolution.resolved.bin : undefined;
  };
  const agy = stdioRuntimeHost(ctx);
  const codexAvailable = () => Boolean(locateCodexExecutable({ env: process.env, ...(process.env.CODEX_BIN ? { override: process.env.CODEX_BIN } : {}) }));
  const readRuntimeAvailability = async () => {
    if ((process.env.FLEET_TERMINAL_CMD ?? "").trim()) return { claude: true, antigravity: true, codex: true };
    return { claude: Boolean(await resolveClaudeExecutable()), antigravity: Boolean(locateAgy(agy)), codex: codexAvailable() };
  };
  const { store: modelSettingsStore, homes, recordAnthropicCost, ensureClaudeNativeModels, onClaudeNativeModelsChanged,
    readProviderStatuses, subscribeProviderStatus, readEnabledModels } = startModelPool({
    ...ctx,
    host: { ...ctx.host, storage: quota.storage },
    readAntigravityQuota: quota.readAntigravityQuota,
    spawnCliAuthProcess: quota.spawnCliAuthProcess,
    isLocalCliRequest: quota.isLocalCliRequest,
    resolveAgy: quota.resolveAgy,
    readRuntimeAvailability,
    syncAntigravityAuth: quota.syncAntigravityAuth,
    syncPlugins: commodoreLaunch.syncPlugins,
    openJudge: (request, accounts, recordCost) => openAgentRuntime({
      spawnProcess: ctx.spawnAgentProcess,
      runtimes: { stdio: agy, homes: accounts, recordAnthropicCost: recordCost, modelSpeed },
    }, {
      ...request, instructions: { mode: "replace", text: request.instructions },
      resident: false, isolateTools: true, judge: true, builtins: [], inputs: {}, settlement: "result-required",
    }),
    // Claude alias의 버전은 런치가 쓰는 바로 그 실행 파일에게 묻는다.
    resolveClaudeExecutable,
  });
  function modelSpeed(model: string) {
    const id = findCatalogModel(model)?.id;
    const selected = resolveModelPoolSelection(modelSettingsStore.read()).models.find((entry) => entry.id === id);
    if (!selected?.serviceTier) return undefined;
    return { model: selected.id, speed: selected.serviceTier === "priority" ? "fast" as const : "ultrafast" as const };
  }
  const readCliStatus = async (model: string): Promise<CommodoreCliStatusView> => {
    const provider = runtimeProvider(model);
    if (provider === "antigravity") return { cli: "agy", status: locateAgy(agy) ? "ready" : "missing" };
    if (provider === "codex") return { cli: "codex", status: codexAvailable() ? "ready" : "missing" };
    if (!await resolveClaudeExecutable()) return { status: "missing" };
    if (provider === "anthropic") return { status: "ready" };
    const state = await homes.claude.auth();
    return { status: state.status === "signed_out" || state.status === "other_auth" ? "signedout" : "ready" };
  };
  // Claude 별칭의 버전 이름도 같은 CLI 표에서 온다. 표가 바뀌면(어느 경로가 물었든) 열린 화면이 다시 읽는다.
  const models = createModelRosterHost({ readProviderStatuses, readModelSettings: modelSettingsStore.read, ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}) });
  const modelRoster = registerModelRosterRoutes(ctx, models);
  ctx.host.lifecycle.registerCleanup(onClaudeNativeModelsChanged(modelRoster.notify));
  ctx.host.lifecycle.registerCleanup(subscribeProviderStatus(modelRoster.notify));
  registerTerminalSettingsRoutes(ctx, {
    commodoreAgentSettings,
    modelSettingsStore,
    readProviderStatuses,
    ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}),
    onModelPoolChanged: modelRoster.notify,
  });
  const chatTransport = createAgentChatTransport(ctx);
  registerWsHandler(ctx, "/", chatTransport.handleUpgrade, { method: "GET", path: "", summary: "Open the Agent Chat WebSocket transport.", category: "Console Execution", gate: "one-use-ticket", transport: "websocket" });
  ctx.host.lifecycle.registerCleanup(() => chatTransport.stop());
  const unsubscribeDelete = ctx.host.events.subscribe(OBJECTIVE_DELETED_EVENT_CHANNEL, (payload) => {
    if (!isObjectiveDeletedEvent(payload) || payload.pluginId !== null) return;
    chatTransport.invalidateTicketsForSession(payload.objectiveId);
    // 브라우저 컨텍스트(탭·쿠키)도 Objective 과 함께 사라진다 — 남겨 두면 엔진이 유휴 종료에 닿지 못한다.
    ctx.host.browserMcp?.revokeObjective(payload.objectiveId);
    // 닫힌 Objective 이 띄운 허용 요청은 답할 자리가 없다 — 붙잡힌 호출을 푼다.
    ctx.host.useRequests?.settle(payload.objectiveId);
  });
  ctx.host.lifecycle.registerCleanup(unsubscribeDelete);
  registerExperimentRoutes(ctx);
  const agent = await registerAgentRoutes(ctx, chatTransport, {
    organize,
    agentOptionsService: ctx.agentOptions,
    commodoreAgentSettings,
    ...(commodorePluginDirs ? { commodorePluginDirs } : {}),
    ...(commodorePluginEnv ? { commodorePluginEnv } : {}),
    ...(commodoreAutoMemoryEnabled ? { commodoreAutoMemoryEnabled } : {}),
    compactCeiling: () => modelSettingsStore.read().compactCeiling ?? null,
    homes, recordAnthropicCost, modelSpeed,
    chatHistory: commodoreLaunch.chatHistory,
    pluginHomes: commodoreLaunch.pluginHomes,
    readProviderStatuses,
    readCliStatus,
    // 지휘관 채팅은 사령관과 같은 별칭 고정을 쓴다.
    ...(models.pinClaudeVersion ? { pinClaudeVersion: models.pinClaudeVersion } : {}),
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
    homes, recordAnthropicCost, modelSpeed,
    readModelCompactCeiling: () => modelSettingsStore.read().compactCeiling ?? null,
    readModelSettings: modelSettingsStore.read,
    /** 설치된 Claude Code가 별칭을 푸는 버전 조회. 플러그인 로스터 포트의 별칭 고정이 쓴다. */
    ...(ensureClaudeNativeModels ? { ensureClaudeNativeModels } : {}),
    /** 플러그인 로스터가 실행 쪽과 같은 로그인 판정을 쓰도록 넘긴다. 캐시가 비면 미상(전체 노출)이다. */
    readProviderStatuses,
    /** 모델 `enabled-models` 본문. 사령관·지휘관의 `fleet-models` 도구가 읽는다. */
    readEnabledModels: readEnabledModels,
    /** 첨부 보관소의 지난 실행 잔재 회수. 부트스트랩이 runtime lock을 쓴 직후에만 부른다. */
    reclaimAttachmentLeftovers: agent.reclaimAttachmentLeftovers,
    actions: agent.actions,
    listSessions: agent.listSessions,
    subscribeSessionChanged: agent.subscribeSessionChanged,
    subscribeSessionEvents: agent.subscribeSessionEvents,
    stopForArchive: async (objectiveRecord: import("@fleet-console/protocol/features/objectives/shared/records/types").ObjectiveRecord, _preserveState = true) => {
      chatTransport.invalidateTicketsForSession(objectiveRecord.id);
      await agent.stopForArchive(objectiveRecord.id);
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
