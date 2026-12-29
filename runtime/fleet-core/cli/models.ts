import { buildModelCatalog, createModelSettingsStore, resolveModelPoolSelection } from "@fleet-console/models";
import { createConsoleDataPaths } from "../core/host/bootstrap/paths.js";

/** Read the active slot only. No move of old data, account discovery or CLI startup. */
export function listModels(env: NodeJS.ProcessEnv, json: boolean): string {
  const settings = createModelSettingsStore({ filePath: createConsoleDataPaths({ env }).file("modelSettings") }).read();
  const selection = resolveModelPoolSelection(settings);
  const enabled = new Map(selection.models.map((model) => [model.id, model]));
  const models = buildModelCatalog().providers.flatMap((provider) => provider.models.map((model) => {
    const selected = enabled.get(model.id);
    return {
      id: model.id,
      provider: provider.id,
      name: model.name,
      contextWindow: model.contextWindow,
      enabled: selected !== undefined,
      efforts: selection.effortExposure[model.id] ?? model.effort?.levels ?? [],
      speed: selected?.serviceTier === "ultrafast" ? "ultrafast" : selected?.fast ? "fast" : "standard",
    };
  }));
  if (json) return `${JSON.stringify({ models }, null, 2)}\n`;
  const lines = models.map((model) => [
    model.enabled ? "on " : "off", model.id, model.contextWindow, model.efforts.join("/"), model.speed,
  ].join("  "));
  return `${lines.join("\n")}\n`;
}
