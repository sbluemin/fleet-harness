import fs from "node:fs";
import type { ConsoleRosterCommodore } from "@fleet-console/protocol/desktop/console-section";
import { consoleRosterCommanders, consoleRosterFace, consoleRosterPreview, type RosterCommodoreEntry } from "./roster.js";
import { createCommodoreSidebar, type CommodoreSidebarPersistence } from "./sidebar-layout.js";
import { COMMODORE_SIDEBAR_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";
import os from "node:os";
import { openClaudeMcpControl } from "@fleet-console/agent-runtime/claude";
import { createFleetPluginAuth } from "./fleet-plugin-auth.js";
import { createMcpVault } from "./mcp-vault.js";
import { createMcpOAuth } from "./mcp-oauth.js";
import { createMcpRelay } from "./mcp-relay.js";
import { runtimeRevision } from "../../execution/host/agent/runtime-port.js";
import { stripConsoleInternalEnv } from "../../execution/host/agent/launch-env.js";
import type { FolderGrantStore } from "../../workspace/host/theaters/theater-domain.js";
import { createCommodoreDeletion, type CommodoreDeletionHost } from "./deletion.js";
export type { CommodoreDeletionHost } from "./deletion.js";
import { previewPlainText } from "@fleet-console/protocol/features/commodore/shared/last-message";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { admiralSessionPlugins, objectiveSessionPlugins, splitPluginId } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import { EMPTY_RUN_TOTALS, type CommodoreAsk } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { CommodoreStoreError } from "./errors.js";
import { createCommodoreOwnership } from "./ownership.js";
export { createCommodoreOwnership } from "./ownership.js";
export { prepareTheaterRegistryRetirement } from "./registry-retirement.js";
export { migrateCommodoreAliases } from "./alias-migration.js";
import type { HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import type { HttpPort } from "@fleet-console/infra/http/host-ports";
import type { AttachmentHost } from "../../execution/shared/agent.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import type { ExperimentsHost } from "../../settings/shared/experiment-ports.js";
import type { EventPort } from "@fleet-console/infra/http/host-ports";
import type { WorkspacePaths } from "../../workspace/host/path-port.js";
import path from "node:path";
import type { CommodoreBoardAdapter, CommodoreBoardHost } from "../../objectives/shared/commodore-board.js";
import type { CommodoreEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { TaskforceEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { createConsoleIsolatedAgentHost, createConsoleResidentAgentHost, type ConsoleResidentAgentDeps } from "../../execution/host/agent/console-resident.js";
import { createCommodoreRoutes, commodoreActive } from "./routes.js";
import { commodoreChatState, createCommodoreStore, type DelegationRoute } from "./store.js";
import { createTaskforceFeature } from "./taskforce/index.js";
import { createRoomHome } from "./taskforce/fleet-home.js";
import { createRoomMachine } from "./taskforce/fleet-machine.js";
import { appendAdmiralDelegation, appendAdmiralTaskforceDelegation, createCommodoreMessenger, type ForwardedImage } from "./messaging.js";
import { createAdmiralMailbox, type AdmiralQuery, type AdmiralQueryInbox } from "./admiral-query.js";
import { createDeckSpeech, type DeckTurn } from "./deck-speech.js";
import type { MemoryEntry } from "./memory.js";
import { createCommodoreCreator } from "./creation.js";
import { createCommodoreManagementTools } from "./console-tools.js";
import { createCommodorePlugins, residentPluginWorkspace } from "./plugins.js";
export { readMcpAuthSignal } from "./plugin-auth.js";
import type { OwnedProcessPort } from "@fleet-console/process";
import { createCommodoreSupervisor } from "./supervisor.js";
import { COMMODORE_CHANNEL, isAdmiralDelegationEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { ApprovalCore } from "@fleet-console/approval";
import { assignWorldVillageSeats } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { bindDescriptionProposals, type DescriptionProposalBinding } from "./description-proposals.js";

export interface CommodoreFeatureDeps {
  readonly worldStampCount?: () => number;
  readonly composerTools?: import("../../execution/host/composer-tools.js").ComposerTools;
  readonly listPluginHomes?: () => Promise<readonly { provider: "codex" | "antigravity"; home: string }[]>;
  readonly folderGrants?: Pick<FolderGrantStore, "consume">;
  readonly deletion?: CommodoreDeletionHost;
  readonly ownership?: ReturnType<typeof createCommodoreOwnership>;
  readonly created?: (commodoreId: string) => void;
  readonly beforeTheatersChange?: (commodoreId: string) => void;
  /** Console 단위 설정 저장소의 주입 포트. 엔티티의 strict state에는 표시 순서를 쓰지 않는다. */
  readonly order?: { readonly read: () => readonly string[]; readonly write: (commodoreIds: readonly string[]) => void };
  readonly sidebar?: CommodoreSidebarPersistence;
  readonly paths: WorkspacePaths;
  readonly events: EventPort;
  readonly experiments: (ExperimentsHost | undefined);
  readonly models: (ModelRosterHost | undefined);
  readonly attachments: (AttachmentHost | undefined);
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly agent: ConsoleResidentAgentDeps;
  /** 마켓플레이스 받기·설치에 쓰는 `claude` CLI 를 Console 수명에 묶어 띄운다. */
  readonly processes?: OwnedProcessPort;
  /** 콘솔 승인 코어. 있으면 설명 변경 제안을 등록한다. 실험 스위치가 아니다. */
  readonly approvals?: ApprovalCore;
  /** 사령관 세션에만 싣는 모델 도구 묶음(`fleet-models`). Console 조립부가 정한다. */
  readonly modelTools?: import("../../execution/shared/agent.js").AgentToolGroup;
  /** 사령관의 응답 말투 — 조립이 아바타 책을 읽어 주입한다. 사령관 호스트는 아바타 책을 직접 읽지 않는다. */
  readonly voiceOf?: (commodoreId: string) => import("./prompt.js").CommodoreVoice | null;
  /** 명부는 아바타 책의 표시용 모습만 받는다 — 처음 배정한 모습·저장 경로는 건네지 않는다. */
  readonly rosterLookOf?: (commodoreId: string) => ConsoleRosterCommodore["look"];
  /**
   * 그 사령관의 진행 중 지휘관 — 사이드바와 같은 순서·진행·한 낱말. 없으면 이름만 내보낸다.
   * 목표 저장은 조립부가 읽고, 여기에는 이미 계약 모양으로 접은 목록만 온다.
   */
  readonly rosterCommandersOf?: (commodoreId: string, stalled: readonly string[]) => ReturnType<typeof consoleRosterCommanders> & {
    /** 사람이 답할 기준·검토·후속의 수. 완료한 목표에 남은 후속도 센다. */
    readonly holds: number;
    /** 이 사령관의 플릿 브라우저가 사람을 기다리는 까닭. */
    readonly handoff?: string;
  };
  /**
   * Console의 로컬 오류 로그(`errors.jsonl`) 포트 — 조립부(core)가 건넨다. 사령관 세션이 턴 실패 원문을 여기 남기고,
   * feature는 core를 직접 import하지 않는다.
   */
  readonly recordFailure?: (kind: string, error: unknown) => void;
  /**
   * 사령관 채팅이 답할 수 있는가 — 사령관 세션을 여는 것과 같은 CLI 리졸버·실행 환경으로 읽기 전용 판정한다.
   * 자격 증명은 읽기만 한다. 없으면 라우트는 `ready`다.
   */
  readonly readCliStatus?: (model: string) => Promise<import("@fleet-console/protocol/features/commodore/shared/contracts/cli-status").CommodoreCliStatusView>;
}

/**
 * `commodore` 채널에서 화면(브라우저·앱 이벤트 스트림)으로 나가는 사건. 제독 위임 턴은 원장에 남기되 사람의 1:1 대화·미읽음으로는
 * 흘리지 않는다 — 답은 admiral_report로 제독에게 간다. in-process 구독자(제독 위임 추적)는 원래 사건을 그대로 받는다.
 */
export function commodoreScreenEvent(payload: unknown): unknown | null {
  const event = payload as CommodoreEvent | null;
  if (event?.op === "state") return { ...event, state: commodoreChatState(event.state) };
  if (event?.op === "transcript" && isAdmiralDelegationEntry(event.entry)) return null;
  if (event?.op === "live" && isAdmiralDelegationEntry(event.live)) return null;
  return payload;
}

function projectAskQuestions(ask: CommodoreAsk) {
  return ask.questions.map((question) => ({
    id: question.id,
    header: question.header,
    text: question.text,
    multiSelect: question.multiSelect,
    options: question.options.map((option) => ({ id: option.id, label: option.label, description: option.description })),
  }));
}

function openDelegationAsks(asks: readonly CommodoreAsk[]) {
  return asks.filter((ask) => !ask.settled && (ask.admiralDelegationId || ask.taskforceId)).map((ask) => ({
    id: ask.id,
    ...(ask.admiralDelegationId ? { admiralDelegationId: ask.admiralDelegationId } : {}),
    ...(ask.taskforceId ? { taskforceId: ask.taskforceId } : {}),
    reason: ask.reason,
    objectiveId: ask.objectiveId,
    questions: projectAskQuestions(ask),
  }));
}

/** Console 조합이 소유하는 UUID 엔티티와 비영속 상주 실행. */
export function createCommodoreFeature(deps: CommodoreFeatureDeps) {
  let board: CommodoreBoardAdapter | null = null;
  let restored = false;
  let disposed = false;
  const ownership = deps.ownership ?? createCommodoreOwnership(deps.paths);
  const { entities, theaterIds } = ownership;
  const releaseChannel = deps.events.registerSseChannel(COMMODORE_CHANNEL, commodoreScreenEvent);
  const releaseSidebarChannel = deps.events.registerSseChannel(COMMODORE_SIDEBAR_CHANNEL);
  const agent = createConsoleResidentAgentHost(deps.agent);
  const isolatedAgent = createConsoleIsolatedAgentHost(deps.agent);
  let rooms: { readonly home: ReturnType<typeof createRoomHome>; readonly machine: ReturnType<typeof createRoomMachine> } | undefined;
  const emit = (event: CommodoreEvent | TaskforceEvent) => {
    deps.events.publish(COMMODORE_CHANNEL, event);
    if (event.op === "state") rooms?.home.namesChanged();
  };
  const plugins = createCommodorePlugins({
    ...(deps.listPluginHomes ? { listPluginHomes: deps.listPluginHomes } : {}),
    root: path.join(deps.paths.consoleDataDir, "commodore-plugins"),
    executable: deps.agent.resolveExecutablePath,
    ...(deps.processes ? { processes: deps.processes } : {}),
  });
  /** 이 콘솔의 제독과, 이 콘솔을 머신으로 둔 함대의 제독. 서로의 위임은 모른다. */
  const routes = new Set<DelegationRoute>();
  const route: DelegationRoute = (commodoreId, objectiveId, origin, turn) => {
    // 지금 도는 턴이나 그 목표를 처음 맡긴 제독이 먼저다. 두 제독이 같은 목표를 이어받아도 일이 옮겨 가지 않는다.
    const owner = [...routes].find((resolve) => (turn && resolve(commodoreId, undefined, undefined, turn)) || (origin && resolve(commodoreId, undefined, origin)));
    for (const resolve of owner ? [owner] : routes) { const found = resolve(commodoreId, objectiveId, origin, turn); if (found) return found; }
    return undefined;
  };
  const store = createCommodoreStore({ route, dirOf: entities.dirOf, commodoreIds: entities.ids, theatersOf: entities.theatersOf, theaterIdsOf: theaterIds, replaceTheatersInIndex: entities.replaceTheatersInIndex, emit });
  // 승인 채널은 조립이 이미 열었다. 여기서는 타입만 등록하고, 퇴역한 정보 제안 대기분은 조용히 정리한다.
  let proposals: DescriptionProposalBinding | null = null;
  let noteProposal = (_commodoreId: string, _kind: "description-proposal", _outcome: string) => {};
  if (deps.approvals) {
    const known = (id: string) => entities.dirOf(id) !== null;
    deps.approvals.silence(() => {
      for (const request of deps.approvals!.snapshot().requests) {
        if (request.type === "commodore.intel") deps.approvals!.withdraw(request.id);
      }
    });
    proposals = bindDescriptionProposals({
      core: deps.approvals, store, known,
      onSettled: (proposerId, status, reason) => noteProposal(proposerId, "description-proposal", reason ?? status),
      onReplaced: (proposerId) => noteProposal(proposerId, "description-proposal", "replaced"),
    });
  }
  /**
   * 목표 세션에 실을 id — 전역 설치 목록에서 `objectiveExcluded` 를 걸러 싣는다.
   * 뺀 목록이 없으면 설치한 전역 플러그인을 모두 싣는다. 사령관 세션(`plugins` 아래)과 인증은 이 함수를 쓰지 않는다.
   */
  const objectiveIds = (): readonly string[] =>
    objectiveSessionPlugins(plugins.listGlobal(), plugins.listGlobalExcluded());
  /**
   * TF 삭제는 사이드바 한 줄도 함께 걷는다 — 순서와 섹션 소속에서 id를 뺀다.
   * 사령관 삭제 경로(서버 cleanup)가 같은 일을 하므로 두 삭제는 같은 뒷정리를 공유한다.
   */
  const forgetTaskforceRow = (taskforceId: string) => {
    try {
      if (deps.order) {
        const order = deps.order.read();
        if (order.includes(taskforceId)) deps.order.write(order.filter((id) => id !== taskforceId));
      }
    } catch (error) { console.warn(`[objectives] taskforce sidebar order cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
    try {
      const persistence = deps.sidebar;
      const layout = persistence?.read();
      if (persistence && layout && layout.membership[taskforceId] !== undefined) {
        const { [taskforceId]: _dropped, ...membership } = layout.membership;
        persistence.write({ ...layout, membership });
      }
    } catch (error) { console.warn(`[objectives] taskforce sidebar membership cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  const resolveGlobalPlugins = () => plugins.resolve(plugins.listGlobal());
  /** 제독 세션에 실을 id — 설치 목록에서 `admiralExcluded` 를 걸러 싣는다. */
  const admiralIds = (): readonly string[] =>
    admiralSessionPlugins(plugins.listGlobal(), plugins.listAdmiralExcluded());
  let globalPluginRevision = 0;
  /** 제독의 켜짐·꺼짐만 바뀐 횟수 — 제독의 다음 턴만 새 세션으로 열고 사령관 세션은 그대로 둔다. */
  let admiralReachRevision = 0;
  const resolveGlobalPlugin = (pluginId: string) => {
    if (!plugins.listGlobal().includes(pluginId)) return null;
    return { id: pluginId, label: plugins.displayName(pluginId) || plugins.resolve([pluginId])[0]?.name || splitPluginId(pluginId).plugin };
  };
  const taskforce = createTaskforceFeature({
    consoleDataDir: deps.paths.consoleDataDir, events: deps.events, http: deps.http, security: deps.security,
    isKnownCommodore: (id) => entities.ids().includes(id) || rooms?.home.far(id) !== undefined,
    resolveGlobalPlugin,
    onDeleted: forgetTaskforceRow,
    fleet: {
      canJoin: (id) => entities.ids().includes(id) || rooms?.home.far(id)?.capable === true,
      createsAtFleet: () => rooms?.machine.createsAtFleet() === true,
      isMoved: (id) => rooms?.machine.isMoved(id) === true,
      names: () => rooms?.home.names() ?? {},
    },
  });
  const isLocal = (id: string) => entities.dirOf(id) !== null;
  const roomDeps = { consoleDataDir: deps.paths.consoleDataDir, isLocal, ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}) };
  /** 함대의 방. 이 콘솔의 방을 다른 머신의 사령관에게 잇고, 이 콘솔의 사령관을 함대 콘솔의 방에 잇는다. */
  rooms = {
    home: createRoomHome({
      ...roomDeps, store: taskforce.store, aliasOf: (id) => store.read(id)?.alias,
      judging: { read: (id) => supervisor.taskforceJudging.read(id), report: (...args) => supervisor.taskforceJudging.report(...args) },
    }),
    machine: createRoomMachine({
      ...roomDeps, local: taskforce.store,
      isBusy: (id) => supervisor.taskforceBusy(id),
      judging: {
        read: (id, members) => supervisor.taskforceJudging.read(id, members),
        peers: (id, judging) => supervisor.taskforceJudging.report(id, (rooms!.machine.taskforces.read(id)?.members ?? []).filter((member) => !isLocal(member)), judging, Infinity),
      },
      requeue: (ids) => supervisor.requeueTaskforces(ids),
    }),
  };
  const { home, machine } = rooms;
  const created = (commodoreId: string) => {
    deps.created?.(commodoreId);
    assignVillageSeats();
  };
  const createFromCommodore = createCommodoreCreator({ ownership, store, sendMessage: (from, input) => messageFromCommodore(from, input), ...(deps.models ? { models: deps.models } : {}), created });
  const supervisor = createCommodoreSupervisor({
    accountRevision: (model) => runtimeRevision(deps.agent.runtimes, model),
    store, agent, isolatedAgent, board: () => board, theaterIds, cwd: entities.dirOf, isDeleting: ownership.isDeleting,
    ...(deps.attachments ? { attachments: deps.attachments } : {}),
    experiments: () => deps.experiments?.read() ?? DEFAULT_EXPERIMENT_SETTINGS,
    ...(deps.experiments?.subscribe ? { subscribeExperiments: deps.experiments.subscribe } : {}),
    ...(deps.models ? { models: deps.models } : {}),
    theater: (commodoreId, theaterId) => {
      const root = ownership.theaterPath(commodoreId, theaterId);
      try { return root && fs.realpathSync.native(root) === root && fs.statSync(root).isDirectory() ? { label: path.basename(root) || root, root } : null; }
      catch { return null; }
    },
    managementTools: (commodoreId, turn) => createCommodoreManagementTools({
      stopping: turn.stopping,
      list: () => orderedIds().filter((id) => entities.dirOf(id) !== null).map((id) => ({ commodoreId: id, alias: store.read(id)?.alias, theaters: entities.theatersOf(id) })),
      create: (input) => createFromCommodore(commodoreId, input),
      message: (input) => input.to === "admiral" ? admiralMailbox.reply(commodoreId, input) : messageFromCommodore(commodoreId, input, turn),
    }),
    plugins: resolveGlobalPlugins,
    ...(deps.modelTools ? { modelTools: deps.modelTools } : {}),
    ...(deps.voiceOf ? { voiceOf: deps.voiceOf } : {}),
    emit,
    ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}),
    taskforce: machine.taskforces,
    farCommodore: (id) => {
      const row = home.far(id);
      if (row) return { alias: row.alias ?? row.label, live: row.live };
      const alias = machine.nameOf(id);
      return alias ? { alias, live: true } : undefined;
    },
    onTaskforceEvent: (event) => {
      // 함대 콘솔의 방은 그 콘솔의 화면이 그린다.
      if (machine.taskforces.isFar(event.taskforceId)) return;
      emit(event);
      home.judgingChanged(event.taskforceId);
    },
    ...(proposals ? { proposals: (commodoreId: string) => proposals!.forCommodore(commodoreId) } : {}),
  });
  noteProposal = (commodoreId, kind, status) => supervisor.noteProposal(commodoreId, kind, status);
  /**
   * 키·토큰·버전이 바뀐 전역 플러그인 — 목록은 그대로라 저장소 사건이 없으므로 감독자에게 직접 알려 모든 사령관의
   * 다음 턴을 새 세션(새 환경·새 MCP 연결)으로 연다. 목표 세션은 다음 실행부터 받는다.
   */
  const pluginsChanged = (pluginIds: readonly string[]) => {
    const global = new Set(plugins.listGlobal());
    if (!pluginIds.some((id) => global.has(id))) return;
    globalPluginRevision++;
    for (const commodoreId of entities.ids()) supervisor.replaceSessionNext(commodoreId);
  };
  /**
   * 전역 플러그인 알림. 목록이 바뀌면 모든 사령관의 다음 턴을 새 세션으로 연다. 토글만 바뀌면 세션은 그대로 두고
   * 사건만 낸다(하단 알약이 목록을 다시 읽는다). 목표 세션은 어느 쪽이든 다음 실행부터, 제독은 다음 턴부터 받는다.
   */
  const announceGlobalPlugins = (next: readonly string[], rotate: boolean) => {
    if (rotate) globalPluginRevision++;
    const list = [...next];
    for (const commodoreId of entities.ids()) {
      if (rotate) supervisor.replaceSessionNext(commodoreId);
      emit({ op: "global-plugins", commodoreId, theaterIds: theaterIds(commodoreId), plugins: list });
    }
  };
  const globalPluginsChanged = (next: readonly string[]) => { pluginAuth.invalidate(); announceGlobalPlugins(next, true); };
  const globalPluginReachChanged = (admiral: boolean) => {
    if (admiral) admiralReachRevision++;
    announceGlobalPlugins(plugins.listGlobal(), false);
  };
  const pluginAuth = createFleetPluginAuth({
    installed: () => plugins.listGlobal(),
    oauth: createMcpOAuth(createMcpVault(deps.paths.consoleDataDir)),
    relay: createMcpRelay(),
    servers: (ids) => plugins.authServers(ids),
    env: (ids) => plugins.pluginEnv(ids),
    changed: pluginsChanged,
    homes: deps.agent.runtimes?.homes,
    control: {
      // cwd만 임시 폴더다. 보안 저장소는 현재 구독 세션과 동일한 경로로 Claude Code가 직접 관리한다.
      async open(servers, env, configDir, checkAccount) {
        const executablePath = await deps.agent.resolveExecutablePath();
        const cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), "fleet-plugin-auth-"));
        const release = () => fs.promises.rm(cwd, { recursive: true, force: true });
        try {
          checkAccount();
          const control = openClaudeMcpControl({ executablePath, env: { ...stripConsoleInternalEnv(process.env), ...env },
            configDir, cwd, servers, spawnProcess: deps.agent.spawnProcess });
          return { control, release };
        } catch (error) { await release(); throw error; }
      },
    },
  });
  const messageFromCommodore = createCommodoreMessenger({ store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id) });
  const admiralMailbox = createAdmiralMailbox({
    store, assertWritable: ownership.assertWritable, acceptsMessage: (id) => supervisor.acceptsMessage(id),
    enqueue: (id, request) => supervisor.enqueueAdmiralQuery(id, request),
    cancel: (id, queryId) => supervisor.cancelAdmiralQuery(id, queryId),
  });
  const deckSpeech = createDeckSpeech({
    isolatedAgent,
    coordinates: (id) => supervisor.speechCoordinates(id),
    profile: (id) => {
      const state = store.read(id);
      const theaters = ownership.theaterSummaries(id).map(({ label }) => label);
      let memoryIndex = "";
      let memories: readonly MemoryEntry[] = [];
      try {
        memoryIndex = store.memory.index(id);
        memories = store.memory.list(id);
      } catch { /* 기억을 읽지 못해도 말은 한다. */ }
      return {
        name: state?.alias ?? theaters[0] ?? "Commodore",
        ...(state?.description.text ? { description: state.description.text } : {}),
        voice: deps.voiceOf?.(id) ?? null,
        theaters,
        memoryIndex,
        memories,
        transcript: store.transcriptRead(id, { limit: 100 }).entries,
        objectives: (board?.boardSummary?.(id, { limit: 12 }) ?? []).filter(({ status }) => status === "open").map(({ title }) => title),
      };
    },
    ask: (id, query, own) => { admiralMailbox.ask(id, query, own); },
    cancelAsk: (id, queryId) => admiralMailbox.cancel(id, queryId),
    addCost: (id, costUsd) => { try { store.addRunTotals(id, { costUsd }); } catch { /* 합계 기록 실패가 말을 막지 않는다. */ } },
  });
  const host: CommodoreBoardHost = {
    registerBoard(adapter) {
      if (disposed) throw new Error("commodore_disposed");
      if (board) throw new Error("commodore_board_registered");
      board = adapter;
      if (restored) supervisor.sync("restart");
      return () => { if (board === adapter) { board = null; supervisor.sync(); } };
    },
    commander(id) {
      const state = id ? store.read(id) : null;
      if (!state?.commanderModel) return null;
      // 저장된 지휘관 모델이 로스터 밖이면(제거된 모델·꺼진 공급자) 지휘관 로스터의 기존 폴백으로 선다 —
      // 사령관 자신의 좌표(supervisor.resolveCoordinates)와 같은 models.resolve 규칙이다. 저장값은 고쳐 쓰지 않는다.
      const resolved = deps.models?.resolve(
        { model: state.commanderModel, ...(state.commanderEffort ? { effort: state.commanderEffort } : {}) },
        "launch",
      );
      if (resolved?.fallback) return { model: resolved.model, ...(resolved.effort ? { effort: resolved.effort } : {}) };
      const speed = state.commanderSpeed ?? (state.commanderFast === true ? "fast" as const : state.commanderFast === false ? "standard" as const : undefined);
      return { model: state.commanderModel, ...(state.commanderEffort ? { effort: state.commanderEffort } : {}), ...(speed ? { speed } : {}) };
    },
    session(id) {
      const running = id ? supervisor.status(id)?.session : undefined;
      return running?.model ? { model: running.model, ...(running.effort ? { effort: running.effort } : {}) } : null;
    },
    coordinates(id) {
      return id ? supervisor.coordinates(id) : null;
    },
  };
  const context = { consoleDataDir: deps.paths.consoleDataDir, host: { experiments: deps.experiments, attachments: deps.attachments, http: deps.http, security: deps.security } };
  const summary = (commodoreId: string, isEnabled?: () => boolean): ConsoleCommodoreSummary => {
    const state = store.read(commodoreId);
    if (!state) throw new CommodoreStoreError("commodore_unavailable");
    const theaters = ownership.theaterSummaries(commodoreId);
    const active = board !== null && (isEnabled ? isEnabled() : commodoreActive(context, store, commodoreId));
    const last = store.transcriptLast(commodoreId);
    const lastResponse = store.transcriptLast(commodoreId, "commodore");
    const replies = store.transcriptReplies(commodoreId);
    return { commodoreId, ...(state.alias ? { alias: state.alias } : {}), label: state.alias ?? theaters[0]?.label ?? "Commodore", theaters, active, replies, run: { ...(supervisor.status(commodoreId) ?? { phase: active ? "idle" : "off" }), totals: state.run ?? EMPTY_RUN_TOTALS }, ...(last ? { last } : {}), ...(lastResponse ? { lastResponse } : {}), ...(state.world ? { world: state.world } : {}) };
  };
  /**
   * 좌측 목록 한 줄의 순서 — 사령관과 TF가 한 모델에 산다. 저장된 순서는 두 종류의 id를
   * 함께 들고, 저장에 없는 행(새로 생긴·복원된)은 사령관 먼저·TF 나중으로 뒤에 붙는다.
   * 기존 저장(사령관만)은 그대로 읽히고, 알 수 없는 id는 읽을 때 버린다.
   */
  const taskforceIds = (onSkipped?: () => void): readonly string[] | undefined => {
    try { return taskforce.store.availableTaskforces(onSkipped); }
    catch { return undefined; }
  };
  const knownRowIds = (tfIds: readonly string[] = taskforceIds() ?? []): Set<string> => new Set([...entities.ids(), ...tfIds]);
  const orderedIds = (known: Set<string> = knownRowIds(), tfIds?: readonly string[]): readonly string[] => {
    const stored = (deps.order?.read() ?? []).filter((id) => known.has(id));
    const missingCommodores = entities.ids().filter((id) => !stored.includes(id));
    const missingTaskforces = [...(tfIds ?? taskforceIds() ?? [])]
      .filter((id) => !stored.includes(id) && !missingCommodores.includes(id))
      .sort((a, b) => {
        let at = 0; let bt = 0;
        try { at = taskforce.store.read(a)?.createdAt ?? 0; } catch { /* 읽을 수 없는 TF는 맨 앞으로 */ }
        try { bt = taskforce.store.read(b)?.createdAt ?? 0; } catch { /* 읽을 수 없는 TF는 맨 앞으로 */ }
        return at - bt || (a < b ? -1 : a > b ? 1 : 0);
      });
    return [...new Set([...stored, ...missingCommodores, ...missingTaskforces])];
  };
  /** 더 월드 마을 자리 번호가 없는 사령관에게 목록 순서대로 빈 번호를 준다. 실패해도 생성과 기동을 막지 않는다. */
  const assignVillageSeats = () => {
    try {
      const ids = orderedIds().filter((id) => entities.dirOf(id) !== null && store.read(id) !== null);
      const seats = assignWorldVillageSeats(ids.map((id) => store.read(id)?.world?.villageSeat));
      ids.forEach((id, index) => store.setVillageSeat(id, seats[index]!));
    } catch (error) { console.warn(`[commodore] village seat assignment failed: ${error instanceof Error ? error.message : String(error)}`); }
  };
  /** 사이드바 행 이동의 쓰기 판정 — 사령관은 소유 판정, TF는 존재 판정을 쓴다. 둘 다 아니면 404다. */
  const assertRowWritable = (id: string) => {
    if (entities.dirOf(id)) { ownership.assertWritable(id); return; }
    if (!taskforce.store.read(id)) throw new CommodoreStoreError("unknown_commodore");
  };
  const commodoreDeletion = deps.deletion ? createCommodoreDeletion({ ownership, store, supervisor, host: deps.deletion, consoleDataDir: deps.paths.consoleDataDir, summary,
    protectedDirectories: () => entities.ids().flatMap((id) => entities.theatersOf(id).map((row) => row.path)),
    removing: (commodoreId, ids) => emit({ op: "removing", commodoreId, theaterIds: ids }),
    removed: (commodoreId, ids) => emit({ op: "removed", commodoreId, theaterIds: ids }),
  }) : undefined;
  /**
   * 사령관 삭제는 TF 성원에서도 뺀다 — 속한 TF마다 `member-removed` system 항목을 남긴다.
   * 정리가 실패해도 삭제 자체를 막지 않는다(다음 TF 읽기가 다시 볼 수 있게 id만 남는다).
   */
  const deletion = commodoreDeletion ? {
    preview: (id: string, language?: "en" | "ko") => commodoreDeletion.preview(id, language),
    remove: async (id: string, alias: string, language?: "en" | "ko") => {
      const result = await commodoreDeletion.remove(id, alias, language);
      try { taskforce.store.removeCommodoreFromAll(id); }
      catch (error) { console.warn(`[objectives] taskforce member cleanup failed: ${error instanceof Error ? error.message : String(error)}`); }
      machine.leave(id);
      return result;
    },
  } : undefined;
  const sidebar = createCommodoreSidebar({
    persistence: deps.sidebar, ids: () => [...knownRowIds()], order: orderedIds, assertWritable: assertRowWritable,
    changed: () => deps.events.publish(COMMODORE_SIDEBAR_CHANNEL, { op: "changed" }),
  });
  const commodoreRoutes = createCommodoreRoutes(context, store, {
    worldStampCount: deps.worldStampCount,
    composerTools: deps.composerTools,
    ...(deps.models ? { models: deps.models } : {}),
    sidebar, plugins, pluginAuth, pluginsChanged, globalPluginsChanged, globalPluginReachChanged, deletion, assertWritable: ownership.assertWritable,
    ...(deps.readCliStatus ? { cliStatus: (id) => deps.readCliStatus!(supervisor.coordinates(id)?.model ?? "") } : {}),
    theaterIds, summary,
    list: () => orderedIds().filter((id) => entities.dirOf(id) !== null).map((id) => summary(id)),
    listSnapshot: () => {
      // 첫 TF 열거가 throw했거나 개별 항목이 빠진 부분 스캔이면 재사용하지 않고 원래 재열거 경로로 회복한다.
      let skipped = false;
      const scannedTfIds = taskforceIds(() => { skipped = true; });
      const reusableTfIds = scannedTfIds && !skipped ? scannedTfIds : undefined;
      const known = knownRowIds(scannedTfIds ?? []);
      const firstOrder = orderedIds(known, reusableTfIds);
      let enabled: boolean | undefined;
      const isEnabled = () => enabled ??= (deps.experiments?.read() ?? DEFAULT_EXPERIMENT_SETTINGS).commodore;
      const commodores = firstOrder.filter((id) => entities.dirOf(id) !== null).map((id) => summary(id, isEnabled));
      const order = reusableTfIds ? firstOrder : orderedIds();
      const sidebarLayout = reusableTfIds ? sidebar.read(known) : sidebar.read();
      return { commodores, order, sidebarLayout };
    },
    order: orderedIds,
    roster: () => {
      const layout = sidebar.read();
      const ids = orderedIds().filter((id) => entities.dirOf(id) !== null);
      // 접힘은 빼고 섹션을 펼친 순서다. 섹션 없는 행은 사이드바처럼 맨 뒤에 둔다.
      const ordered = [...layout.sections.flatMap((section) => ids.filter((id) => layout.membership[id] === section.id)), ...ids.filter((id) => !layout.membership[id])];
      return ordered.map((id): RosterCommodoreEntry => {
        const state = store.read(id);
        const status = supervisor.status(id);
        const asks = state?.asks?.filter((ask) => !ask.admiralDelegationId && !ask.settled).length ?? 0;
        const name = state?.alias || ownership.theaterSummaries(id).find((theater) => theater.label)?.label || "Commodore";
        // 사이드바 행과 같은 출처 — 사령관의 마지막 응답 한 줄. 사람 말·운영 줄은 그 함수가 이미 걸러 둔다.
        const preview = consoleRosterPreview(store.transcriptLast(id, "commodore")?.text);
        const listed = deps.rosterCommandersOf?.(id, status?.stalled ?? []);
        const decisions = asks + (listed?.holds ?? 0);
        const commanders = listed?.commanders ?? [];
        const moreCommanders = listed?.moreCommanders ?? 0;
        const memberOf = layout.sections.length > 0 ? layout.membership[id] : undefined;
        const section = memberOf && layout.sections.some((item) => item.id === memberOf) ? memberOf : undefined;
        return { id, name: name.replace(/[\u0000-\u001f\u007f]/gu, " ").slice(0, 120), look: deps.rosterLookOf?.(id) ?? null,
          run: status?.phase === "turn" ? "working" : asks > 0 ? "waiting" : "quiet",
          ...(section ? { section } : {}),
          ...(preview ? { preview } : {}),
          ...(commanders.length > 0 ? { commanders } : {}),
          ...(moreCommanders > 0 ? { moreCommanders } : {}),
          ...(listed ? { board: { face: consoleRosterFace(status?.phase, decisions), ...(status?.phase === "turn" && status.step ? { step: status.step } : {}), decisions,
            replies: store.transcriptReplies(id), ...(status?.failedMessage ? { needsRetry: true as const } : {}), ...(listed.handoff ? { handoff: listed.handoff } : {}),
            rows: listed.rows, ...(listed.moreRows > 0 ? { more: listed.moreRows } : {}) } } : {}) };
      });
    },
    rosterTaskforces: () => {
      const layout = sidebar.read();
      return taskforce.store.list().map(({ id, name, topic, members, lastSeq, counts, judging, chainPaused, preview }) => ({
        id, name, topic, members, lastSeq, counts, judging, ...(chainPaused ? { chainPaused } : {}),
        ...(layout.membership[id] ? { section: layout.membership[id] } : {}),
        ...(preview ? { preview: consoleRosterPreview(previewPlainText(preview.text)) ?? "" } : {}),
      }));
    },
    setOrder: (requested) => {
      if (!deps.order) throw new CommodoreStoreError("commodore_unavailable");
      const known = knownRowIds();
      const next = [...new Set(requested.filter((id) => known.has(id)))];
      const previous = deps.order.read();
      if (next.length === previous.length && next.every((id, index) => id === previous[index])) return;
      deps.order.write(next);
      // 순서는 Console 전체의 투영이다. 첫 사령관 행의 state 사건으로 목록을 무효화하되,
      // 사령관이 하나도 없으면 사이드바 changed로 무효화한다. 엔티티 파일은 쓰지 않는다.
      const first = orderedIds().find((id) => entities.dirOf(id) !== null);
      const state = first ? store.read(first) : null;
      if (first && state) emit({ op: "state", commodoreId: first, theaterIds: theaterIds(first), state, change: "order" });
      else deps.events.publish(COMMODORE_SIDEBAR_CHANNEL, { op: "changed" });
    },
    create: (alias) => { const id = ownership.create(); created(id); store.setAlias(id, alias); store.announceCreated(id); return id; },
    addTheater: async (id, folderGrantId) => {
      const root = deps.folderGrants?.consume(folderGrantId);
      if (!root) throw new CommodoreStoreError("invalid_folder_grant");
      let canonical: string;
      try {
        canonical = fs.realpathSync.native(root);
        if (!fs.statSync(canonical).isDirectory()) throw new Error();
      } catch { throw new CommodoreStoreError("theater_unavailable"); }
      ownership.assertWritable(id);
      try {
        if (fs.realpathSync.native(root) !== canonical || fs.realpathSync.native(canonical) !== canonical || !fs.statSync(canonical).isDirectory()) throw new Error();
      } catch { throw new CommodoreStoreError("theater_unavailable"); }
      try { deps.beforeTheatersChange?.(id); } catch { throw new CommodoreStoreError("objective_owner_recovery_required"); }
      const rows = entities.theatersOf(id);
      if (!rows.some((row) => row.path === canonical)) store.setTheaters(id, [...rows, { path: canonical }]);
      return deps.paths.workspaceHash(canonical);
    },
    removeTheater: (id, theaterId) => {
      try { deps.beforeTheatersChange?.(id); } catch { throw new CommodoreStoreError("objective_owner_recovery_required"); }
      const root = ownership.theaterPath(id, theaterId);
      store.setTheaters(id, entities.theatersOf(id).filter((row) => row.path !== root));
    },
    acceptsMessage: (id) => supervisor.acceptsMessage(id),
    run: (id) => supervisor.status(id), retry: (id) => supervisor.retry(id), retryNewSession: (id) => supervisor.retryNewSession(id), skipFailed: (id) => supervisor.skipFailed(id), stopTurn: (id) => supervisor.stopTurn(id), clear: (id) => supervisor.clear(id), consolidateMemory: (id) => supervisor.consolidateMemory(id),
    boardReady: () => board !== null,
    objective: (id) => {
      for (const commodoreId of entities.ids()) {
        const found = board?.objective(commodoreId, id);
        if (found) return found;
      }
      return null;
    },
  });
  const apiRoutes = [...commodoreRoutes, ...taskforce.routes];
  /** 방의 성원은 다른 머신에 살 수 있다. */
  const labelOf = (id: string): string => store.read(id)?.alias ?? ownership.theaterSummaries(id)[0]?.label ?? home.far(id)?.label ?? "Commodore";
  const acceptsMessage = (id: string): boolean => {
    const row = home.far(id);
    return row ? row.live && row.acceptsMessage : supervisor.acceptsMessage(id);
  };
  return {
    host,
    /** 미전환 사이드바의 표시 facts. 세션 좌표·설정·기록은 내보내지 않는다. */
    sidebarFacts: () => orderedIds().filter((id) => entities.dirOf(id) !== null).map((id) => ({
      id, name: store.read(id)?.alias || ownership.theaterSummaries(id).find((theater) => theater.label)?.label || "Commodore",
      phase: supervisor.status(id)?.phase ?? "idle", step: supervisor.status(id)?.step ?? null,
      asks: store.read(id)?.asks?.filter((ask) => !ask.admiralDelegationId && !ask.settled).length ?? 0,
      preview: consoleRosterPreview(store.transcriptLast(id, "commodore")?.text) ?? "",
    })),
    /** 사이드바 순서대로의 사령관 id — 전역 브라우저가 사령관 스페이스를 같은 순서로 늘어놓는다. TaskForce 는 빠진다. */
    commodoreIds: (): readonly string[] => { const commodores = new Set(entities.ids()); return orderedIds().filter((id) => commodores.has(id)); },
    /** 전역 브라우저 등 공유 화면이 사령관 스페이스를 구별할 표시 이름. */
    label: (id: string): string => { const state = store.read(id); return state ? state.alias ?? ownership.theaterSummaries(id)[0]?.label ?? "Commodore" : ""; },
    /**
     * Admiral(실험 기능)이 실제 사령관 실행 경로로 조회·위임·응답 회수·질문 답변을 수행하기 위한 명시적 포트.
     * `features/admiral`은 `features/commodore/host`를 직접 import하지 않고 조립부(`server.ts`)가 이 포트를 주입한다.
     */
    admiralBridge: {
      // 제독에게 꺼 둔 플러그인은 세션에도 없으므로 참조로도 받지 않는다.
      resolveGlobalPlugin: (pluginId: string) => admiralIds().includes(pluginId) ? resolveGlobalPlugin(pluginId) : null,
      globalPlugins: {
        revision: () => globalPluginRevision + admiralReachRevision,
        workspace: () => residentPluginWorkspace(plugins.resolve(admiralIds())),
      },
      listCommodores: () => orderedIds().filter((id) => entities.dirOf(id) !== null).map((id) => {
        const state = store.read(id);
        const theaters = ownership.theaterSummaries(id).map((theater) => ({
          theaterId: theater.theaterId,
          label: theater.label,
        }));
        const run = supervisor.status(id);
        const openAsks = openDelegationAsks(state?.asks ?? []);
        const unreadAnsweredTaskforceIds = [...new Set((state?.asks ?? [])
          .filter((ask) => ask.settled?.outcome === "answered" && ask.readAt === undefined && ask.taskforceId)
          .map((ask) => ask.taskforceId!))];
        return {
          commodoreId: id,
          ...(state?.alias ? { alias: state.alias } : {}),
          label: state?.alias ?? theaters[0]?.label ?? "Commodore",
          ...(state?.description.text ? { description: state.description.text } : {}),
          phase: run?.phase ?? (board !== null ? "idle" : "off"),
          step: run?.step ?? null,
          acceptsMessage: supervisor.acceptsMessage(id),
          openAsks,
          ...(unreadAnsweredTaskforceIds.length ? { unreadAnsweredTaskforceIds } : {}),
          theaters,
        };
      }),
      dispatchToCommodore: (commodoreId: string, text: string, delegationId: string, images: readonly ForwardedImage[] = []) => {
        ownership.assertWritable(commodoreId);
        const state = store.read(commodoreId);
        if (!state) throw new CommodoreStoreError("unknown_commodore");
        if (!supervisor.acceptsMessage(commodoreId)) throw new CommodoreStoreError("commodore_unavailable");
        const entry = appendAdmiralDelegation(store, commodoreId, { text, delegationId, images });
        return {
          commodoreId,
          commodoreAlias: state.alias ?? ownership.theaterSummaries(commodoreId)[0]?.label ?? "Commodore",
          seq: entry.seq,
          at: entry.at,
        };
      },
      /** 제독의 읽기 전용 질문 — 사령관 본체가 1:1 기록을 남기지 않는 별도 턴에서 답한다. */
      askCommodore: (commodoreId: string, query: AdmiralQuery, inbox?: AdmiralQueryInbox) => admiralMailbox.ask(commodoreId, query, inbox),
      refreshAskRoutes: (id: string) => store.refreshAskRoutes(id),
      connectDelegations: (resolve: DelegationRoute) => {
        routes.add(resolve);
        return () => { routes.delete(resolve); };
      },
      /** 갑판에서 사령관이 하는 말 한마디. 어느 세션에서 말할지는 그쪽이 정한다. */
      speakOnDeck: async (commodoreId: string, turn: DeckTurn, signal: AbortSignal) => {
        ownership.assertWritable(commodoreId);
        return deckSpeech.speakOnDeck(commodoreId, turn, signal);
      },
      recallsDeck: (commodoreId: string, planId: string) => deckSpeech.inOwnContext(commodoreId, planId),
      leaveDeck: (planId: string) => deckSpeech.forget(planId),
      connectQueryInbox: (inbox: AdmiralQueryInbox) => admiralMailbox.connect(inbox),
      cancelAsk: (commodoreId: string, queryId: string) => admiralMailbox.cancel(commodoreId, queryId),
      recallDelegation: (commodoreId: string, delegationId: string, messageSeq?: number) =>
        store.read(commodoreId) ? supervisor.recallDelegation(commodoreId, delegationId, messageSeq) : "none" as const,
      deliveredSeq: (target: { readonly commodoreId: string } | { readonly taskforceId: string }, delegationId: string): number | null => {
        if ("taskforceId" in target) {
          if (!taskforce.store.read(target.taskforceId)) return null;
          // 끊긴 동안 방에 많은 말이 오갔어도 받은 위임을 다시 받지 않게, 찾을 때까지 거슬러 읽는다.
          for (let before: number | undefined; ;) {
            const page = taskforce.store.readLedger(target.taskforceId, { limit: 200, ...(before !== undefined ? { before } : {}) });
            const found = page.entries.find((entry) => entry.admiralDelegationId === delegationId);
            if (found || !page.hasMore || !page.entries.length) return found?.seq ?? null;
            before = Math.min(...page.entries.map((entry) => entry.seq));
          }
        }
        if (!store.read(target.commodoreId)) return null;
        return store.delegationEntries(target.commodoreId, delegationId, 0).find((entry) => entry.kind === "message")?.seq ?? null;
      },
      readObjectiveClosing: (commodoreId: string, objectiveIds: readonly string[], options?: { readonly afterSeq?: number; readonly afterAt?: number; readonly delegationId?: string }) =>
        store.read(commodoreId) ? store.objectiveClosingReplies(commodoreId, objectiveIds, options) : { replies: {}, settled: [] },
      readCommodore: (commodoreId: string, options?: { readonly requestSeq?: number; readonly afterSeq?: number; readonly stateOnly?: boolean; readonly limit?: number; readonly delegationId?: string }) => {
        const state = store.read(commodoreId);
        if (!state) return null;
        const afterSeq = options?.afterSeq ?? 0;
        const entries = options?.stateOnly ? [] : options?.delegationId
          ? store.delegationEntries(commodoreId, options.delegationId, afterSeq)
            .filter((entry) => entry.kind === "text" || entry.kind === "result" || entry.kind === "tool" || entry.kind === "wake" || entry.kind === "delegation-report"
              || entry.kind === "skipped" || entry.kind === "undelivered" || entry.kind === "requeued" || entry.kind === "error")
            .map((entry) => entry.kind === "error"
              ? { kind: "error" as const, seq: entry.seq, at: entry.at, code: entry.code }
              : entry)
          : (options?.requestSeq !== undefined
            ? store.transcriptRequest(commodoreId, options.requestSeq)
            : store.transcriptRead(commodoreId, { limit: Math.min(Math.max(options?.limit ?? 40, 1), 100) }).entries)
            .filter((entry) => entry.kind === "text" || entry.kind === "message" || entry.kind === "result")
            .filter((entry) => entry.seq > afterSeq)
            .map((entry) => entry.kind === "result"
              ? { kind: entry.kind, seq: entry.seq, at: entry.at, admiralDelegationId: entry.admiralDelegationId, outcome: entry.outcome, error: entry.error, detail: entry.detail }
              : { kind: entry.kind, seq: entry.seq, at: entry.at, admiralDelegationId: entry.admiralDelegationId, text: entry.text });
        const run = supervisor.status(commodoreId);
        const openAsks = openDelegationAsks(state.asks ?? []);
        return {
          commodoreId,
          alias: state.alias ?? ownership.theaterSummaries(commodoreId)[0]?.label ?? "Commodore",
          ...(state.description.text ? { description: state.description.text } : {}),
          phase: run?.phase ?? (board !== null ? "idle" : "off"),
          step: run?.step ?? null,
          acceptsMessage: supervisor.acceptsMessage(commodoreId),
          openAsks,
          answerPending: !!options?.delegationId && state.asks?.some((ask) => ask.admiralDelegationId === options.delegationId
            && ask.settled?.outcome === "answered" && ask.readAt === undefined) === true,
          errandOpen: !!options?.delegationId && state.errands?.some((errand) => errand.admiralDelegationId === options.delegationId) === true,
          entries,
          theaters: ownership.theaterSummaries(commodoreId).map((theater) => ({ theaterId: theater.theaterId, label: theater.label })),
        };
      },
      answerCommodoreAsk: (commodoreId: string, askId: string, answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[]) => {
        ownership.assertWritable(commodoreId);
        const state = store.read(commodoreId);
        if (!state) throw new CommodoreStoreError("unknown_commodore");
        const result = store.askAnswer(commodoreId, askId, answers);
        return { askId: result.ask.id, repeated: result.repeated };
      },
      listTaskforces: () => {
        return taskforce.store.list().map((summary) => ({
          taskforceId: summary.id,
          name: summary.name,
          topic: summary.topic,
          members: summary.members.map((commodoreId) => ({
            commodoreId,
            label: labelOf(commodoreId),
            acceptsMessage: acceptsMessage(commodoreId),
          })),
          judging: [...summary.judging],
          chainPaused: summary.chainPaused === true,
          lastSeq: summary.lastSeq,
          createdAt: summary.createdAt,
        }));
      },
      dispatchToTaskforce: (taskforceId: string, text: string, delegationId: string, mentions: readonly string[] = [], images: readonly ForwardedImage[] = []) => {
        const state = taskforce.store.read(taskforceId);
        if (!state) throw new CommodoreStoreError("unknown_taskforce");
        if (!state.members.length) throw new CommodoreStoreError("taskforce_empty");
        const uniqueMentions = [...new Set(mentions)];
        if (uniqueMentions.some((id) => !state.members.includes(id))) throw new CommodoreStoreError("invalid_request");
        const targets = uniqueMentions.length ? uniqueMentions : state.members;
        if (!targets.some(acceptsMessage)) throw new CommodoreStoreError("commodore_unavailable");
        const { state: next, entry } = appendAdmiralTaskforceDelegation(taskforce.store, taskforceId, { text, mentions: uniqueMentions, delegationId, images });
        return {
          taskforceId: next.id,
          taskforceName: next.name,
          memberIds: [...next.members],
          seq: entry.seq,
          at: entry.at,
        };
      },
      postToTaskforce: (taskforceId: string, text: string, options?: { readonly mentions?: readonly string[]; readonly replyTo?: number; readonly delegationId?: string }) => {
        const state = taskforce.store.read(taskforceId);
        if (!state) throw new CommodoreStoreError("unknown_taskforce");
        if (!state.members.length) throw new CommodoreStoreError("taskforce_empty");
        const uniqueMentions = [...new Set(options?.mentions ?? [])];
        if (uniqueMentions.some((id) => !state.members.includes(id))) throw new CommodoreStoreError("invalid_request");
        const { state: next, entry } = taskforce.store.append(taskforceId, {
          speaker: { kind: "admiral" },
          text,
          mentions: uniqueMentions,
          ...(options?.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
          ...(options?.delegationId ? { admiralDelegationId: options.delegationId } : {}),
        });
        return {
          taskforceId: next.id,
          taskforceName: next.name,
          seq: entry.seq,
          at: entry.at,
        };
      },
      readTaskforce: (taskforceId: string, options?: { readonly afterSeq?: number; readonly limit?: number; readonly stateOnly?: boolean }) => {
        const state = taskforce.store.read(taskforceId);
        if (!state) return null;
        const afterSeq = options?.afterSeq ?? 0;
        const limit = Math.min(Math.max(options?.limit ?? 60, 1), 200);
        const page = options?.stateOnly ? { entries: [], hasMore: false } : taskforce.store.readLedger(taskforceId, { limit });
        const entries = page.entries
          .filter((entry) => entry.seq > afterSeq)
          .map((entry) => ({
            seq: entry.seq,
            at: entry.at,
            speaker: entry.speaker.kind === "commodore"
              ? { kind: "commodore" as const, commodoreId: entry.speaker.commodoreId, alias: labelOf(entry.speaker.commodoreId) }
              : entry.speaker,
            text: entry.text,
            mentions: [...entry.mentions],
            ...(entry.replyTo !== undefined ? { replyTo: entry.replyTo } : {}),
            ...(entry.admiralDelegationId ? { admiralDelegationId: entry.admiralDelegationId } : {}),
            ...(entry.actions?.length ? { actions: entry.actions.map((action) => ({ kind: action.kind, objectiveId: action.objectiveId, title: action.title })) } : {}),
          }));
        const pendingJudgmentMembers = state.chain.paused ? [] : state.members.filter((memberId) => {
          try {
            return taskforce.store.pending(taskforceId, memberId).some((entry) => {
              if (entry.speaker.kind === "system" || entry.deferred || (entry.actions?.length && !entry.text)) return false;
              if (entry.speaker.kind === "person" || entry.speaker.kind === "admiral") return !entry.mentions.length || entry.mentions.includes(memberId);
              return entry.speaker.commodoreId !== memberId && entry.mentions.includes(memberId);
            });
          } catch {
            return false;
          }
        });
        const memberSet = new Set([
          ...state.members,
          ...entries.flatMap((entry) => entry.speaker.kind === "commodore" ? [entry.speaker.commodoreId] : []),
        ]);
        const members = [...memberSet].map((commodoreId) => {
          const cState = store.read(commodoreId);
          const run = supervisor.status(commodoreId);
          const away = home.far(commodoreId);
          if (away) return {
            commodoreId, label: labelOf(commodoreId), inRoom: state.members.includes(commodoreId),
            phase: away.live ? away.phase : "off" as const, acceptsMessage: acceptsMessage(commodoreId), readSeq: state.readSeq[commodoreId] ?? 0,
            openAsks: away.openAsks.map((ask) => ({ ...ask, commodoreId, commodoreAlias: labelOf(commodoreId) })),
            unreadAnsweredTfAsks: away.unreadAnsweredTaskforceIds?.includes(taskforceId) ? 1 : 0,
          };
          const openAsks = (cState?.asks ?? []).filter((ask) => !ask.settled).map((ask) => ({
            id: ask.id,
            ...(ask.admiralDelegationId ? { admiralDelegationId: ask.admiralDelegationId } : {}),
            ...(ask.taskforceId ? { taskforceId: ask.taskforceId } : {}),
            commodoreId,
            commodoreAlias: labelOf(commodoreId),
            reason: ask.reason,
            objectiveId: ask.objectiveId,
            questions: projectAskQuestions(ask),
          }));
          const unreadAnsweredTfAsks = (cState?.asks ?? []).filter((ask) => ask.taskforceId === taskforceId && ask.settled?.outcome === "answered" && ask.readAt === undefined).length;
          return {
            commodoreId,
            label: labelOf(commodoreId),
            inRoom: state.members.includes(commodoreId),
            phase: run?.phase ?? (board !== null ? "idle" : "off"),
            ...(run?.reason ? { phaseReason: run.reason } : {}),
            acceptsMessage: supervisor.acceptsMessage(commodoreId),
            readSeq: state.readSeq[commodoreId] ?? 0,
            openAsks,
            unreadAnsweredTfAsks,
          };
        });
        return {
          taskforceId: state.id,
          name: state.name,
          topic: state.topic,
          members,
          judging: state.chain.paused ? [] : [...(state.judging?.judging ?? [])],
          reviewing: state.chain.paused ? [] : [...(state.judging?.reviewing ?? [])],
          outcomes: { ...(state.judging?.outcomes ?? {}) },
          pendingJudgmentMembers,
          chain: {
            count: state.chain.count,
            limit: state.chain.limit,
            paused: state.chain.paused,
            ...(state.chain.pause ? { pauseSeq: state.chain.pause.seq, pendingTargets: [...state.chain.pause.targets] } : {}),
          },
          lastSeq: state.lastSeq,
          entries,
          hasMore: page.hasMore,
        };
      },
    },
    routes: apiRoutes,
    /** TaskForce 저장소 — 판단·깨움 런타임과 TF 화면이 쓰는 TF 원장의 주인이다. */
    taskforce: taskforce.store,
    rooms: { home, machine },
    sync: () => { restored = true; assignVillageSeats(); supervisor.sync("restart"); },
    /** 응답 말투가 바뀌었다 — 진행 중인 턴은 끊지 않고 다음 턴을 새 세션으로 연다(모델 변경과 같은 경로). */
    replaceSessionNext: (commodoreId: string) => supervisor.replaceSessionNext(commodoreId),
    /** 목표 세션에 활성화된 전역 플러그인 목록(`objectiveSessionPlugins` 결과)과 표시 이름. */
    objectivePlugins: (): readonly { readonly id: string; readonly label: string }[] =>
      objectiveIds().map((id) => ({ id, label: plugins.resolve([id])[0]?.name || splitPluginId(id).plugin })),
    /** 목표의 지휘관·구성원 세션이 여는 전역 플러그인 경로 — `objectiveExcluded` 만 거른다. 사령관 세션은 거르지 않는다. */
    pluginHomes: plugins.homes,
    mcpRelay: pluginAuth.mcpRelay,
    pluginDirs: (_commodoreId?: string): readonly string[] => plugins.resolve(objectiveIds()).map((plugin) => plugin.path),
    /** 그 플러그인 MCP 선언의 `${VAR}` 키 — 목표 세션에 실리는 전역 id만. 같은 세션의 자식 환경에 얹는다. */
    pluginEnv: (_commodoreId?: string): Readonly<Record<string, string>> => plugins.pluginEnv(objectiveIds()),
    async dispose() {
      if (disposed) return;
      disposed = true;
      home.dispose();
      machine.dispose();
      try { admiralMailbox.dispose(); await supervisor.dispose(); } finally { proposals?.dispose(); await pluginAuth.dispose().catch(() => undefined); await isolatedAgent.dispose().catch(() => undefined); await agent.dispose(); releaseChannel(); releaseSidebarChannel(); }
    },
  };
}
export type CommodoreFeature = ReturnType<typeof createCommodoreFeature>;
