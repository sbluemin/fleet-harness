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
    if (!record(entry) || !exactKeys(entry, entry.defaultEffort === undefined ? ["model", "label", "efforts"] : ["model", "label", "efforts", "defaultEffort"])
      || !record(entry.model) || !exactKeys(entry.model, ["runtime", "id"]) || entry.model.runtime !== "antigravity"
      || !validId(entry.model.id) || !validLabel(entry.label) || seen.has(entry.model.id)
      || !Array.isArray(entry.efforts) || entry.efforts.length > 32) return;
    // Older schema-2 records without a measured effort list are deliberately invalidated.
    const efforts: { readonly id: string; readonly label: string }[] = [];
    const effortIds = new Set<string>();
    for (const option of entry.efforts) {
      if (!record(option) || !exactKeys(option, ["id", "label"]) || !validId(option.id) || option.id.length > 128 || !validLabel(option.label) || effortIds.has(option.id)) return;
      effortIds.add(option.id);
      efforts.push(Object.freeze({ id: option.id, label: option.label }));
    }
    const defaultEffort = entry.defaultEffort;
    if (efforts.length ? typeof defaultEffort !== "string" || !effortIds.has(defaultEffort) : defaultEffort !== undefined) return;
    seen.add(entry.model.id);
    models.push(Object.freeze({ model: Object.freeze({ runtime: "antigravity", id: entry.model.id }), label: entry.label,
      efforts: Object.freeze(efforts), ...(typeof defaultEffort === "string" && { defaultEffort }) }));
  }
  return Object.freeze({ binding: value.binding, models: Object.freeze(models) });
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(value);
}

function validLabel(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, names: readonly string[]): boolean {
  return Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
