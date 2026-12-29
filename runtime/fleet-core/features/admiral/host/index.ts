import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import { ADMIRAL_CHANNEL } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { runtimeRevision } from "../../execution/host/agent/runtime-port.js";
import { createConsoleResidentAgentHost, type ConsoleResidentAgentDeps, type ConsoleResidentAgentHost } from "../../execution/host/agent/console-resident.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import type { AttachmentHost } from "../../execution/shared/agent.js";
import type { AdmiralReferencePorts } from "./references.js";
import { createAdmiralRoutes } from "./routes.js";
import { createAdmiralRuntime } from "./runtime.js";
import { createAdmiralStore } from "./store.js";

export { createAdmiralFleet } from "./fleet/home.js";
export { createFleetServe } from "./fleet/serve.js";
export type { AdmiralCommodorePort, AdmiralObjectiveDetail, AdmiralObjectivesPort } from "./ports.js";

export interface AdmiralFeatureDeps extends AdmiralReferencePorts {
  readonly worldStampCount?: () => number;
  readonly attachments?: AttachmentHost | undefined;
  readonly consoleDataDir: string;
  readonly sendReceiptsFile: string;
  readonly finishInitialPause?: () => void;
  readonly events: EventPort;
  readonly http: HttpPort;
  readonly security: HttpSecurityPort;
  readonly models?: Pick<ModelRosterHost, "resolve">;
  /** 테스트에서 커스텀 상주 호스트를 직접 주입할 때 쓴다. 생략하면 `agentDeps`로 생성한다. */
  readonly agentHost?: ConsoleResidentAgentHost & { dispose?: () => Promise<void> };
  readonly agentDeps?: ConsoleResidentAgentDeps;
  readonly recordFailure?: (kind: string, error: unknown) => void;
  readonly now?: () => number;
}

export function createAdmiralFeature(deps: AdmiralFeatureDeps) {
  const store = createAdmiralStore({
    consoleDataDir: deps.consoleDataDir,
    refreshAskRoutes: (id) => {
      try { deps.commodores.refreshAskRoutes?.(id); }
      catch (error) { deps.recordFailure?.("admiral_ask_route_failed", error); }
    },
    onLedgerWritten: () => deps.commodores.fleet?.ledgerChanged(),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.finishInitialPause ? { pauseOnStartup: true } : {}),
  });
  const pauseOnStartup = !!deps.finishInitialPause;
  const paused = pauseOnStartup && store.pauseAutomaticWork();
  const releaseChannel = deps.events.registerSseChannel(ADMIRAL_CHANNEL);
  const ownedAgent = deps.agentHost ? null : deps.agentDeps ? createConsoleResidentAgentHost(deps.agentDeps) : null;
  const agent = deps.agentHost ?? ownedAgent;
  if (!agent) throw new Error("admiral_agent_host_required");

  const runtime = createAdmiralRuntime({
    store,
    pauseOnStartup,
    agent,
    attachments: deps.attachments,
    accountRevision: (model) => runtimeRevision(deps.agentDeps?.runtimes, model),
    events: deps.events,
    commodores: deps.commodores,
    objectives: deps.objectives,
    ...(deps.models ? { models: deps.models } : {}),
    ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  // 루틴·위임·보고를 모두 기록한 뒤에만 표시를 지운다. 중단되면 다음 시작이 반복한다.
  if (paused) deps.finishInitialPause?.();
  else if (pauseOnStartup) deps.recordFailure?.("admiral_pause_incomplete", new Error("admiral_ledger_unreadable"));

  const routes = createAdmiralRoutes({
    worldStampCount: deps.worldStampCount,
    sendReceiptsFile: deps.sendReceiptsFile,
    store,
    runtime,
    http: deps.http,
    security: deps.security,
    commodores: deps.commodores,
    objectives: deps.objectives,
    composerTools: deps.composerTools,
  });

  let disposed = false;
  return {
    routes,
    store,
    runtime,
    async dispose() {
      if (disposed) return;
      disposed = true;
      try {
        await runtime.dispose();
      } finally {
        if (ownedAgent) await ownedAgent.dispose().catch(() => undefined);
        releaseChannel();
      }
    },
  };
}

export type AdmiralFeature = ReturnType<typeof createAdmiralFeature>;
