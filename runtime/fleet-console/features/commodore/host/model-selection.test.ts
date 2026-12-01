import { toAntigravityModelId } from "@fleet-console/ai-gateway/model-family";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createCommodoreCreator } from "./creation.js";
import { createCommodoreRoutes, type CommodoreRouteContext } from "./routes.js";
import { createCommodoreStore } from "./store.js";

it("projects a legacy Commander preference and admits only verified ACP choices for the Objective role", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "commodore-models-")));
  const id = "commodore-fixture";
  const raw = "claude-gateway--opaque/agy-id";
  const model = toAntigravityModelId(raw);
  const dynamicEffort = "custom/Provider-thought-level-id-beyond-thirty-two-characters";
  const file = path.join(dir, "state.json");
  const original = JSON.stringify({ description: { text: "fixture", rev: 1, updatedAt: 1 }, intel: [], sources: [], model: "sonnet[1m]", effort: "high", commanderRuntime: "antigravity", commanderModel: raw, commanderEffort: dynamicEffort });
  try {
    fs.writeFileSync(file, original);
    const store = createCommodoreStore({ dirOf: (key) => key === id ? dir : null, emit() {}, theatersOf: () => [], theaterIdsOf: () => [] });
    let body: Record<string, unknown>;
    let response: { status: number; value: unknown } = { status: 0, value: undefined };
    const ctx = { host: {
      security: { isTerminalAuthorized: () => true },
      http: { readJsonBody: async () => body, writeJson: (_res: unknown, status: number, value: unknown) => { response = { status, value }; } },
    } } as unknown as CommodoreRouteContext;
    const checkObjectiveAntigravityModel = vi.fn((choice: string, effort?: string) => choice === model && effort === dynamicEffort);
    const routes = createCommodoreRoutes(ctx, store, { checkObjectiveAntigravityModel });
    const send = async (name: string, fields: Record<string, unknown> = {}) => {
      body = { commodoreId: id, ...fields };
      await routes.find((entry) => entry.name === name)!.handler({ req: { method: "POST" } as never, res: {} as never, pathname: name });
      return response;
    };
    const state = await send("commodore/state");
    expect(state).toMatchObject({ status: 200, value: { state: { commanderModel: model, commanderEffort: dynamicEffort, model: "sonnet[1m]" } } });
    expect(state.value).not.toHaveProperty("state.commanderRuntime");
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(await send("commodore/coordinates", { model, effort: "high" })).toMatchObject({ status: 409, value: { error: "commodore_runtime_unsupported" } });
    expect(await send("commodore/commander", { model: raw, runtime: "antigravity", effort: dynamicEffort })).toMatchObject({ status: 400 });
    expect(await send("commodore/commander", { model, effort: "unknown" })).toMatchObject({ status: 409, value: { error: "model_not_in_roster" } });
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(await send("commodore/commander", { model, effort: dynamicEffort })).toMatchObject({ status: 200, value: { state: { commanderModel: model, commanderEffort: dynamicEffort } } });
    expect(checkObjectiveAntigravityModel).toHaveBeenLastCalledWith(model, dynamicEffort);
    expect(await send("commodore/commander", { model: "sonnet", effort: "high", speed: "fast" })).toMatchObject({ status: 200, value: { state: { commanderModel: "sonnet[1m]", commanderEffort: "high", commanderSpeed: "fast" } } });

    const create = createCommodoreCreator({ ownership: { assertWritable() {} } as never, store });
    expect(() => create(id, { alias: "Rejected", theaters: [], description: "", intel: [], model })).toThrow("commodore_runtime_unsupported");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
