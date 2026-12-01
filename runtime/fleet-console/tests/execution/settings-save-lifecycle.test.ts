// @vitest-environment jsdom

import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OBJECTIVE_CATALOG_CHANGED_EVENT } from "../../features/execution/client/objective-records.js";
import { getT as getPoolT } from "../../features/commodore/client/i18n/index.js";
import type { SystemPromptSettingsState, SystemPromptSettingsUpdate } from "../../features/settings/client/execution-settings.js";

const BASE: SystemPromptSettingsState = {
  aiGateway: null,
  aiGatewayCatalog: { providers: [] },
  wireLogEnabled: false,
  compactCeiling: null,
  xaiEndpoint: "cli-proxy",
  aiGatewayLogin: {},
};

const response = (state: SystemPromptSettingsState) => new Response(JSON.stringify(state));

// 저장 응답 경합은 HTTP 라우트 테스트로 잡히지 않는다. 설정값·실패 복원의 경계를 검증한다.
describe("terminal settings save lifecycle", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  // 저장 중 들어온 조작은 거절되지 않고 합쳐진다 — 연달아 고르는 것이 정상 사용이라,
  // 두 번째부터 버리면 사용자가 만진 것이 조용히 되돌아간다. 중간 의도는 보내지 않는다.
  it("coalesces in-flight writes per field while keeping fields and failures isolated", async () => {
    const writes: { readonly field: string; readonly body: unknown; readonly resolve: (response: Response) => void }[] = [];
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method !== "PUT") return Promise.resolve(response(BASE));
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      const field = Object.keys(body)[0]!;
      return new Promise<Response>((resolve) => { writes.push({ field, body: body[field], resolve }); });
    }));
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings();

    const compact = store.setSystemPromptSettingsField("compactCeiling", "early");
    const wireLog = store.setSystemPromptSettingsField("wireLogEnabled", true);
    await expect(store.setSystemPromptSettingsField("compactCeiling", "late")).resolves.toBe(true);
    await expect(store.setSystemPromptSettingsField("compactCeiling", null)).resolves.toBe(true);
    // 화면은 기다리지 않는다 — 마지막으로 고른 것이 즉시 선다.
    expect(store.getSystemPromptSettingsStoreState().state?.compactCeiling).toBeNull();
    expect(store.getSystemPromptSettingsStoreState().savingFields.size).toBe(2);
    expect(writes).toHaveLength(2);

    const compactWrites = () => writes.filter((write) => write.field === "compactCeiling");
    compactWrites()[0]!.resolve(response({ ...BASE, compactCeiling: "early" }));
    // 큐에 남은 마지막 의도만 이어 나간다 — 버려진 중간값 "late"는 보내지 않는다.
    await vi.waitFor(() => expect(compactWrites()).toHaveLength(2));
    expect(compactWrites().map((write) => write.body)).toEqual(["early", null]);
    compactWrites()[1]!.resolve(response({ ...BASE, compactCeiling: null }));
    await expect(compact).resolves.toBe(true);

    writes.find((write) => write.field === "wireLogEnabled")!.resolve(
      new Response(JSON.stringify({ error: "wire log write refused" }), { status: 500 }),
    );
    await expect(wireLog).resolves.toBe(false);
    expect(store.getSystemPromptSettingsStoreState()).toMatchObject({
      // 실패한 필드만 되감고, 합쳐진 저장은 그대로 남는다.
      state: { wireLogEnabled: false, compactCeiling: null },
      error: "wire log write refused",
    });
    expect(store.getSystemPromptSettingsStoreState().savingFields.size).toBe(0);
  });

  it("ignores stale reads after saving and settles cancelled loads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(BASE));
    vi.stubGlobal("fetch", fetchMock);
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings();
    let resolveRead!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; }));
    const read = store.loadSystemPromptSettings();
    fetchMock.mockResolvedValueOnce(response({ ...BASE, wireLogEnabled: true }));
    await store.setSystemPromptSettingsField("wireLogEnabled", true);
    resolveRead(response(BASE));
    await read;
    expect(store.getSystemPromptSettingsStoreState().state?.wireLogEnabled).toBe(true);
    expect(store.getSystemPromptSettingsStoreState().loading).toBe(false);

    const controller = new AbortController();
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; }));
    const cancelled = store.loadSystemPromptSettings(controller.signal);
    controller.abort();
    resolveRead(response(BASE));
    await cancelled;
    expect(store.getSystemPromptSettingsStoreState().loading).toBe(false);
    expect(store.getSystemPromptSettingsStoreState().state?.wireLogEnabled).toBe(true);
  });

  it("keeps ACP activation and model selection separate across failed checks, roster refresh, and stale settings reads", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("prefers-reduced-motion"), addEventListener() {}, removeEventListener() {} }));
    const model = { id: "antigravity--synthetic", name: "Synthetic ACP model", contextWindow: null, fast: false, description: null, effort: { levels: ["low", "adaptive-v2"] } };
    const catalog = { providers: [{ id: "antigravity" as const, models: [model] }] };
    let server = BASE;
    let nextGet: ((signal: AbortSignal | null | undefined) => Promise<Response>) | undefined;
    let resumeGet!: (response: Response) => void;
    let attempts = 0;
    const writes: SystemPromptSettingsUpdate[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/model-auth/state" && !init?.method) return new Response(JSON.stringify({ providers: [] }));
      if (url !== "/api/v1/agent/settings") throw new Error(`Unexpected request: ${url}`);
      if (init?.method !== "PUT") {
        const get = nextGet;
        nextGet = undefined;
        return get ? get(init?.signal) : response(server);
      }
      const update = JSON.parse(init.body as string) as SystemPromptSettingsUpdate;
      writes.push(update);
      if ("antigravityAcpEnabled" in update) {
        const enabled = update.antigravityAcpEnabled;
        const status = enabled ? (++attempts === 1 ? "unavailable" : "checking") : "off";
        server = { ...server, antigravityAcp: { enabled, status }, aiGatewayCatalog: BASE.aiGatewayCatalog };
      } else if ("aiGateway" in update) {
        server = { ...server, aiGateway: update.aiGateway };
      } else {
        throw new Error("Unexpected settings field");
      }
      return response(server);
    }));

    const store = await import("../../features/settings/client/execution-settings.js");
    const { AiGatewayCompactCard } = await import("../../features/ai-gateway/client/gateway-models-card.js");
    const { RoutingPoolPanel, useRoutingPoolData } = await import("../../features/commodore/client/commodore-routing-pool.js");
    const noRoleModels = [] as const;
    const t = getPoolT("en");
    const noOp = () => undefined;
    const Pool = () => createElement(RoutingPoolPanel, { pool: useRoutingPoolData(noRoleModels, t), t, showHelp: false, onCloseHelp: noOp, onOpenQuota: noOp });
    const host = document.createElement("div");
    const root = createRoot(host);
    const toggle = () => host.querySelector<HTMLInputElement>('input[aria-label="Antigravity ACP"]');
    const add = () => [...host.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === t("commodore.pool.addAria", { name: model.name }));
    const changed = () => window.dispatchEvent(new Event(OBJECTIVE_CATALOG_CHANGED_EVENT));
    try {
      await act(async () => { root.render(createElement(Fragment, null, createElement(AiGatewayCompactCard), createElement(Pool))); });
      expect(toggle()).toBeNull(); // An older host did not expose a writable opt-in.
      server = { ...BASE, antigravityAcp: { enabled: false, status: "off" } };
      await act(async () => { changed(); });
      expect(toggle()?.checked).toBe(false);

      const oldState = server;
      nextGet = () => new Promise((resolve) => { resumeGet = resolve; });
      let stale!: Promise<void>;
      await act(async () => { stale = store.loadSystemPromptSettings(); });
      await act(async () => { toggle()!.click(); });
      await act(async () => { resumeGet(response(oldState)); await stale; });
      expect(toggle()?.checked).toBe(true);
      expect(store.getSystemPromptSettingsStoreState().state?.antigravityAcp?.status).toBe("unavailable");
      const row = toggle()!.closest(".ai-gateway-login-row")!;
      expect(row.querySelectorAll("input")).toHaveLength(1);
      expect(row.querySelector("button")).toBeNull();
      expect(add()).toBeUndefined();

      await act(async () => { toggle()!.click(); });
      await act(async () => { toggle()!.click(); });
      expect(writes).toEqual([{ antigravityAcpEnabled: true }, { antigravityAcpEnabled: false }, { antigravityAcpEnabled: true }]);
      expect(add()).toBeUndefined();
      server = { ...server, antigravityAcp: { enabled: true, status: "ready" }, aiGatewayCatalog: catalog };
      await act(async () => { changed(); });
      expect(add()).toBeDefined(); // An empty role roster must not prevent adding the first ACP model.
      const group = add()!.closest(".commodore-pool-pgroup")!;
      expect(group.querySelector("button[aria-pressed]")).toBeNull();
      await act(async () => { add()!.click(); });
      expect(writes.at(-1)).toEqual({ aiGateway: { models: [{ id: model.id }] } });
      expect(group.querySelector("button[aria-pressed]")).toBeNull();
      const chip = () => host.querySelector(`[data-pool-id="${model.id}"]`);
      expect(chip()?.textContent).toContain(t("commodore.pool.acpUnconfirmed"));
      await act(async () => { chip()!.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(); });
      const effort = (id: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${id}"][aria-pressed]`);
      expect(effort("adaptive-v2")?.getAttribute("aria-pressed")).toBe("true");
      await act(async () => { effort("low")!.click(); });
      expect(writes.at(-1)).toEqual({ aiGateway: { models: [{ id: model.id, efforts: ["adaptive-v2"] }] } });
      expect(effort("adaptive-v2")?.disabled).toBe(true);
      await act(async () => { effort("low")!.click(); });
      expect(writes.at(-1)).toEqual({ aiGateway: { models: [{ id: model.id }] } });
      await act(async () => { effort("adaptive-v2")!.click(); });
      expect(writes.at(-1)).toEqual({ aiGateway: { models: [{ id: model.id, efforts: ["low"] }] } });
      await act(async () => { toggle()!.click(); });
      expect(writes.at(-1)).toEqual({ antigravityAcpEnabled: false });
      expect(chip()?.textContent).toContain(t("commodore.pool.acpOff"));
      expect(effort("low")).toBeNull();
      expect(store.getSystemPromptSettingsStoreState().state?.aiGateway?.models).toEqual([{ id: model.id, efforts: ["low"] }]);
    } finally {
      await act(async () => { root.unmount(); });
    }
  });
});
