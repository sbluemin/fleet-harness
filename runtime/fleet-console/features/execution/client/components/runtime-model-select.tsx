import { useEffect, useState } from "react";

interface RuntimeModelRow { readonly runtime: "antigravity"; readonly model: string; readonly label: string }

export function useRuntimeModels(enabled = true): readonly RuntimeModelRow[] {
  const [models, setModels] = useState<readonly RuntimeModelRow[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetch("/api/v1/agent/runtime-models", { signal: controller.signal }).then(async (response) => {
      if (!response.ok) return;
      const body = await response.json() as { models?: readonly RuntimeModelRow[] };
      if (!controller.signal.aborted && Array.isArray(body.models)) setModels(body.models);
    }).catch(() => undefined);
    return () => controller.abort();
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
