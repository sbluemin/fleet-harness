import { useEffect, useState } from "react";

interface RuntimeModelRow { readonly runtime: "antigravity"; readonly model: string; readonly label: string }

let catalogFlight: Promise<readonly RuntimeModelRow[]> | undefined;
function readRuntimeModels(): Promise<readonly RuntimeModelRow[]> {
  if (!catalogFlight) catalogFlight = fetch("/api/v1/agent/runtime-models", { signal: AbortSignal.timeout(5_000) }).then(async (response) => {
    if (!response.ok) return [];
    const body = await response.json() as { models?: readonly RuntimeModelRow[] };
    return Array.isArray(body.models) ? body.models : [];
  }).catch(() => []).finally(() => { catalogFlight = undefined; });
  return catalogFlight;
}

export function useRuntimeModels(enabled = true): readonly RuntimeModelRow[] {
  const [models, setModels] = useState<readonly RuntimeModelRow[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let subscribed = true;
    void readRuntimeModels().then((catalog) => { if (subscribed) setModels(catalog); });
    return () => { subscribed = false; };
  }, [enabled]);
  return enabled ? models : [];
}

/** The provider catalog is separate from Claude's Gateway roster and quota. */
export function RuntimeModelSelect({ selected, onPick }: { readonly selected?: string; readonly onPick: (model: string | null) => void }) {
  const models = useRuntimeModels();
  if (!selected && !models.length) return null;
  return <label>
    Antigravity
    <select aria-label="Antigravity" value={selected ?? ""} onChange={(event) => onPick(event.currentTarget.value || null)}>
      <option value="">—</option>
      {selected && !models.some((row) => row.model === selected) ? <option value={selected}>{selected}</option> : null}
      {models.map((row) => <option key={row.model} value={row.model}>{row.label}</option>)}
    </select>
  </label>;
}
