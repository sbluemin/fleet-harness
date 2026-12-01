// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ClientModelsCapability } from "../../ai-gateway/shared/model-ports.js";
import type { ModelRoster } from "../../ai-gateway/shared/models.js";
import { commanderCoordinates, commanderValue, CommodoreCoordinateField, type CommodoreStateFields } from "./commodore-controls.js";
import { installCommodoreState, setCommodoreCommander } from "./commodore-state.js";
import type { CommodoreClientDeps } from "./deps.js";
import { getT } from "./i18n/index.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("offers the Antigravity row only for Objective Commander preferences and submits the normal preference body", async () => {
  const t = getT("en");
  const model = "antigravity--Q01EL211bHRp";
  const nativeModel = { model: "opus" };
  const native: ModelRoster = [{ id: "native", label: "Claude", rows: [{ id: "opus", label: "Opus", launch: nativeModel }] }];
  const commander: ModelRoster = [...native, { id: "antigravity", label: "Antigravity", rows: [{ id: model, label: "Commander model", launch: { model } }] }];
  const noopSubscribe = () => () => {};
  const models: ClientModelsCapability = {
    read: (target, role) => target === "launch" && role === "commander" ? commander : native,
    load: vi.fn(async (target, role) => models.read(target, role) ?? []),
    subscribe: noopSubscribe,
    refresh() {},
  };
  const request = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({}));
  // Exercise the real write helper with only the capabilities it and state installation use.
  const deps: Pick<CommodoreClientDeps, "models" | "api" | "consoleEvents" | "experiments"> = {
    models,
    api: { fetch: request, subscribe: noopSubscribe, resync() {} },
    consoleEvents: { subscribe: noopSubscribe },
    experiments: { read: () => null, subscribe: noopSubscribe, update: async () => false, saving: () => false, modelOptions: async () => [] },
  };
  const uninstall = installCommodoreState(deps as CommodoreClientDeps);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const state: CommodoreStateFields = { description: { text: "", rev: 0, updatedAt: 0 }, intel: [], sources: [], commanderModel: "opus", commanderEffort: "high" };
  const chooseOwn = vi.fn();
  const click = async (selector: string, label?: string) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find((node) => label === undefined || node.textContent?.trim() === label);
    expect(button, label ?? selector).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<>
      <CommodoreCoordinateField t={t} target="agent" label="Personal model" value={nativeModel} fallback={nativeModel} onChange={chooseOwn} />
      <CommodoreCoordinateField t={t} target="launch" role="commander" label="Commander preference" value={commanderValue(state)} fallback={nativeModel}
        onChange={(next) => { void setCommodoreCommander("commodore", commanderCoordinates(state, next)); }} />
    </>));
    expect(models.load).toHaveBeenCalledWith("agent", undefined);
    expect(models.load).toHaveBeenCalledWith("launch", "commander");
    await click('button[aria-label="Personal model"]');
    expect(document.querySelector('button[data-group-id="antigravity"]')).toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await click('button[aria-label="Commander preference"]');
    await click('button[data-group-id="antigravity"]', "Antigravity");
    await click('button[role="menuitemradio"]', "Commander model");
    expect(request).toHaveBeenCalledExactlyOnceWith("/commodore/commander", expect.objectContaining({ method: "POST" }));
    expect(JSON.parse(request.mock.calls[0]![1]!.body as string)).toEqual({ commodoreId: "commodore", model });
    expect(chooseOwn).not.toHaveBeenCalled();
    expect(commanderValue({ ...state, commanderModel: model })).toMatchObject({ model });
  } finally {
    act(() => root.unmount());
    host.remove();
    uninstall();
  }
});
