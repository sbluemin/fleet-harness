import { useEffect, useSyncExternalStore } from "react";
import { runtimeModelIdSchema } from "../../shared/role-model.js";

interface RuntimeModelRow { readonly runtime: "antigravity"; readonly model: string; readonly label: string }
type DiscoveryError = "chat_runtime_unavailable" | "chat_runtime_discovery_failed" | "unauthorized";
type Discovery = { readonly phase: "idle" | "checking" | "ready" | "empty" } | { readonly phase: "failed"; readonly error: DiscoveryError };

const API = "/api/v1/agent/runtime-models";
const EMPTY: readonly RuntimeModelRow[] = [];
const INITIAL: { readonly models: readonly RuntimeModelRow[]; readonly discovery: Discovery } = { models: EMPTY, discovery: { phase: "idle" } };
let snapshot = INITIAL;
let catalogFlight: Promise<void> | undefined;
let discoveryFlight: Promise<void> | undefined;
let discoveredVersion = 0;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const readModels = () => snapshot.models;
const readDiscovery = () => snapshot.discovery;
function publish(patch: Partial<typeof INITIAL>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

function parseModels(value: unknown): readonly RuntimeModelRow[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const rows: RuntimeModelRow[] = [];
  for (const row of value.slice(0, 128)) {
    if (row?.runtime !== "antigravity" || typeof row.label !== "string") continue;
    const id = runtimeModelIdSchema.safeParse(row.model);
    const label = row.label.trim().slice(0, 128);
    if (!id.success || !label || seen.has(id.data)) continue;
    seen.add(id.data);
    rows.push({ runtime: "antigravity", model: id.data, label });
  }
  return rows;
}

function readRuntimeModels(): Promise<void> {
  if (!catalogFlight) {
    const started = discoveredVersion;
    catalogFlight = fetch(API, { signal: AbortSignal.timeout(5_000) }).then(async (response) => {
      if (!response.ok) return;
      const body = await response.json() as { models?: unknown } | null;
      const models = parseModels(body?.models);
      // A GET started before an explicit discovery must not undo the newer answer.
      if (models && discoveredVersion === started) publish({ models });
    }).catch(() => {}).finally(() => { catalogFlight = undefined; });
  }
  return catalogFlight;
}

/** Call only from the explicit Objective picker action. GET and subscriptions never discover. */
export function discoverRuntimeModels(): Promise<void> {
  if (!discoveryFlight) {
    discoveryFlight = (async () => {
      let error: DiscoveryError = "chat_runtime_discovery_failed";
      try {
        const response = await fetch(`${API}/discover`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(60_000),
        });
        if (response.status === 401) error = "unauthorized";
        const body = await response.json() as { models?: unknown; error?: unknown } | null;
        if (response.ok) {
          const models = parseModels(body?.models);
          if (models) {
            discoveredVersion += 1;
            publish({ models, discovery: { phase: models.length ? "ready" : "empty" } });
            return;
          }
        } else if (body?.error === "chat_runtime_unavailable" || body?.error === "unauthorized") error = body.error;
      } catch { /* Keep the last verified list if this check failed. */ }
      publish({ discovery: { phase: "failed", error } });
    })().finally(() => { discoveryFlight = undefined; });
    publish({ discovery: { phase: "checking" } });
  }
  return discoveryFlight;
}

export function useRuntimeModelDiscovery(): Discovery {
  return useSyncExternalStore(subscribe, readDiscovery, () => INITIAL.discovery);
}

export function useRuntimeModels(enabled = true): readonly RuntimeModelRow[] {
  const rows = useSyncExternalStore(subscribe, readModels, () => EMPTY);
  useEffect(() => { if (enabled) void readRuntimeModels(); }, [enabled]);
  return enabled ? rows : EMPTY;
}

/** The provider catalog is separate from Claude's Gateway roster and quota. */
export function RuntimeModelSelect({ selected, onPick }: { readonly selected?: string; readonly onPick: (model: string | null) => void }) {
  const models = useRuntimeModels();
  if (!models.length) return null;
  const value = models.some((row) => row.model === selected) ? selected : "";
  return <label>
    Antigravity
    <select aria-label="Antigravity" value={value} onChange={(event) => onPick(event.currentTarget.value || null)}>
      <option value="">—</option>
      {models.map((row) => <option key={row.model} value={row.model}>{row.label}</option>)}
    </select>
  </label>;
}
