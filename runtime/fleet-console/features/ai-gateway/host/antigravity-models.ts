import type { RuntimeModel } from "@fleet-console/agent-runtime/canonical";
import { fromAntigravityModelId, toAntigravityModelId } from "@fleet-console/ai-gateway/model-family";
import { catalogAntigravityModelIntelligence, type AiGatewayCatalogModel, type AiGatewaySettingsStore } from "@fleet-console/ai-gateway";

export interface AntigravityCatalogueSource {
  readModels(): readonly RuntimeModel[] | undefined;
  discoverModels(signal: AbortSignal): Promise<unknown>;
  restoreModels(): Promise<void>;
  clearModels(): void;
}

export function confirmedAntigravityModels(source: AntigravityCatalogueSource | undefined): readonly RuntimeModel[] {
  if (!source) return [];
  try {
    return (source.readModels() ?? []).filter(row => row.model.runtime === "antigravity"
      && fromAntigravityModelId(toAntigravityModelId(row.model.id)) !== undefined);
  } catch { return []; }
}

export function createAntigravityModels(
  source: AntigravityCatalogueSource | undefined,
  store: AiGatewaySettingsStore,
  notify: () => void,
) {
  let pending: Promise<void> | undefined;
  let opening: AbortController | undefined;
  const enabled = () => store.read().antigravityAcpEnabled === true;
  const read = () => enabled() && !opening ? confirmedAntigravityModels(source) : [];

  function confirm(run: (signal: AbortSignal) => Promise<unknown>, signal?: AbortSignal): Promise<void> {
    const earlier = pending;
    const current = new AbortController();
    opening = current;
    const lifetime = signal ? AbortSignal.any([current.signal, signal]) : current.signal;
    const task = (async () => {
      try {
        await earlier;
        if (!lifetime.aborted && enabled()) await run(lifetime);
      } catch { /* Unavailable: don't report install paths or child output. */ }
      finally {
        if (opening === current) {
          opening = undefined;
          notify();
        }
      }
    })();
    pending = task;
    return task;
  }

  return {
    read,
    resolve(model: string): RuntimeModel | undefined {
      const raw = fromAntigravityModelId(model);
      return raw === undefined ? undefined : read().find(row => row.model.id === raw);
    },
    state(): { enabled: boolean; status: "off" | "checking" | "ready" | "unavailable" } {
      const on = enabled();
      return { enabled: on, status: opening ? "checking" : !on ? "off" : read().length ? "ready" : "unavailable" };
    },
    provider(): { readonly id: "antigravity"; readonly models: readonly AiGatewayCatalogModel[] } {
      return { id: "antigravity", models: read().map(row => ({
        id: toAntigravityModelId(row.model.id), name: row.label,
        contextWindow: null, fast: false, ultrafast: false, description: null,
        effort: row.efforts?.length ? { levels: row.efforts.map(level => level.id) } : null,
        intelligence: catalogAntigravityModelIntelligence(row.model.id, row.efforts?.map(level => level.id) ?? []),
      })) };
    },
    restore(): Promise<void> | undefined {
      if (source && enabled()) return confirm(() => source.restoreModels());
    },
    setEnabled(on: boolean, signal: AbortSignal): Promise<void> | undefined {
      if (on === enabled()) return on ? pending : undefined;
      store.writeAntigravityAcpEnabled(on);
      if (!on) {
        opening?.abort();
        opening = undefined;
        try { source?.clearModels(); } finally { notify(); }
        return;
      }
      return source && confirm(signal => source.discoverModels(signal), signal);
    },
  };
}

export type AntigravityModels = ReturnType<typeof createAntigravityModels>;
