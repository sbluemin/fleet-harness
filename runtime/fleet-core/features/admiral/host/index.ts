import type { EventPort, HttpPort, HttpSecurityPort } from "@fleet-console/infra/http/host-ports";
import { ADMIRAL_CHANNEL } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { runtimeRevision } from "../../execution/host/agent/runtime-port.js";
import { createConsoleResidentAgentHost, type ConsoleResidentAgentDeps, type ConsoleResidentAgentHost } from "../../execution/host/agent/console-resident.js";
import type { ModelRosterHost } from "../../models/host/model-ports.js";
import type { ExperimentsHost } from "../../settings/shared/experiment-ports.js";
import type { AttachmentHost } from "../../execution/shared/agent.js";
import type { AdmiralReferencePorts } from "./references.js";
import { createAdmiralRoutes } from "./routes.js";
import { createAdmiralRuntime } from "./runtime.js";
import { createAdmiralStore } from "./store.js";

export type { AdmiralCommodorePort, AdmiralObjectiveDetail, AdmiralObjectivesPort } from "./ports.js";

export interface AdmiralFeatureDeps extends AdmiralReferencePorts {
  readonly attachments?: AttachmentHost | undefined;
  readonly consoleDataDir: string;
  readonly events: EventPort;
  readonly experiments?: ExperimentsHost;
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
  const isEnabled = () => (deps.experiments?.read() ?? DEFAULT_EXPERIMENT_SETTINGS).admiral === true;
  const isStyleEnabled = () => {
    const exp = deps.experiments?.read() ?? DEFAULT_EXPERIMENT_SETTINGS;
    return exp.admiral === true || exp.theWorld === true;
  };
  const releaseChannel = deps.events.registerSseChannel(ADMIRAL_CHANNEL);
  const ownedAgent = deps.agentHost ? null : deps.agentDeps ? createConsoleResidentAgentHost(deps.agentDeps) : null;
  const agent = deps.agentHost ?? ownedAgent;
  if (!agent) throw new Error("admiral_agent_host_required");

  const store = createAdmiralStore({
    consoleDataDir: deps.consoleDataDir,
    refreshAskRoutes: (id) => {
      try { deps.commodores.refreshAskRoutes?.(id); }
      catch (error) { deps.recordFailure?.("admiral_ask_route_failed", error); }
    },
    ...(deps.now ? { now: deps.now } : {}),
  });

  const runtime = createAdmiralRuntime({
    store,
    agent,
    attachments: deps.attachments,
    accountRevision: (model) => runtimeRevision(deps.agentDeps?.runtimes, model),
    events: deps.events,
    isEnabled,
    commodores: deps.commodores,
    objectives: deps.objectives,
    ...(deps.models ? { models: deps.models } : {}),
    ...(deps.recordFailure ? { recordFailure: deps.recordFailure } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  const unsubscribeExperiments = deps.experiments?.subscribe?.(() => {
    void runtime.syncEnabled(isEnabled());
  });

  const routes = createAdmiralRoutes({
    isEnabled,
    isStyleEnabled,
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
      unsubscribeExperiments?.();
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
