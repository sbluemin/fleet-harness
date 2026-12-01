import type { RuntimeModel } from "../canonical/index.js";

/** Host-only cache data. The binding is a change detector, not an installation attestation. */
export interface AntigravityModelSnapshot {
  readonly binding: string;
  readonly models: readonly RuntimeModel[];
}

export function parseAntigravityModelSnapshot(value: unknown): AntigravityModelSnapshot | undefined {
  if (!record(value) || !exactKeys(value, ["binding", "models"]) || typeof value.binding !== "string"
    || !/^[a-f0-9]{64}$/.test(value.binding) || !Array.isArray(value.models) || !value.models.length || value.models.length > 128) return;
  const models: RuntimeModel[] = [];
  const seen = new Set<string>();
  for (const entry of value.models) {
    if (!record(entry) || !exactKeys(entry, ["model", "label"]) || !record(entry.model) || !exactKeys(entry.model, ["runtime", "id"])
      || entry.model.runtime !== "antigravity" || typeof entry.model.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(entry.model.id)
      || typeof entry.label !== "string" || !entry.label.trim() || entry.label.length > 256 || /[\u0000-\u001f\u007f]/u.test(entry.label)
      || seen.has(entry.model.id)) return;
    seen.add(entry.model.id);
    models.push(Object.freeze({ model: Object.freeze({ runtime: "antigravity", id: entry.model.id }), label: entry.label }));
  }
  return Object.freeze({ binding: value.binding, models: Object.freeze(models) });
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, names: readonly string[]): boolean {
  return Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
