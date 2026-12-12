import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SystemPromptSettingsState } from "../../features/settings/client/execution-settings.js";

const BASE: SystemPromptSettingsState = {
  aiGateway: null,
  aiGatewayCatalog: { providers: [] },
  wireLogEnabled: false,
  compactCeiling: null,
  aiGatewayLogin: {},
};

const response = (state: SystemPromptSettingsState) => new Response(JSON.stringify(state));

const cleanups: Array<() => void> = [];

async function bindFreshServer(onRequest: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const { bindActiveServerForTest, bindTestStorage, createFakeServerConnection } = await import("../../core/client/src/runtime/fake-slots.js");
  const { createServerStore } = await import("../../core/client/src/runtime/server-store.js");
  const testStorage = bindTestStorage();
  const conn = createFakeServerConnection({ id: "srv-exec-settings", kind: "home", status: "open", onRequest });
  const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  const unbindServer = bindActiveServerForTest(server);
  cleanups.push(() => {
    unbindServer();
    server.dispose();
    testStorage.unbind();
  });
}

// 저장 응답 경합은 HTTP 라우트 테스트로 잡히지 않는다. 설정값·실패 복원의 경계를 검증한다.
describe("terminal settings save lifecycle", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.unstubAllGlobals();
  });

  // 저장 중 들어온 조작은 거절되지 않고 합쳐진다 — 연달아 고르는 것이 정상 사용이라,
  // 두 번째부터 버리면 사용자가 만진 것이 조용히 되돌아간다. 중간 의도는 보내지 않는다.
  it("coalesces in-flight writes per field while keeping fields and failures isolated", async () => {
    const writes: { readonly field: string; readonly body: unknown; readonly resolve: (response: Response) => void }[] = [];
    await bindFreshServer((_url, init) => {
      if (init?.method !== "PUT") return Promise.resolve(response(BASE));
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      const field = Object.keys(body)[0]!;
      return new Promise<Response>((resolve) => { writes.push({ field, body: body[field], resolve }); });
    });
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
    const requestMock = vi.fn().mockResolvedValue(response(BASE));
    await bindFreshServer((path, init) => requestMock(path, init));
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings();
    let resolveRead!: (response: Response) => void;
    requestMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; }));
    const read = store.loadSystemPromptSettings();
    requestMock.mockResolvedValueOnce(response({ ...BASE, wireLogEnabled: true }));
    await store.setSystemPromptSettingsField("wireLogEnabled", true);
    resolveRead(response(BASE));
    await read;
    expect(store.getSystemPromptSettingsStoreState().state?.wireLogEnabled).toBe(true);
    expect(store.getSystemPromptSettingsStoreState().loading).toBe(false);

    const controller = new AbortController();
    requestMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; }));
    const cancelled = store.loadSystemPromptSettings(controller.signal);
    controller.abort();
    resolveRead(response(BASE));
    await cancelled;
    expect(store.getSystemPromptSettingsStoreState().loading).toBe(false);
    expect(store.getSystemPromptSettingsStoreState().state?.wireLogEnabled).toBe(true);
  });

  it("drops unregistered catalog providers on read while preserving raw aiGateway models and priority", async () => {
    await bindFreshServer(() => Promise.resolve(new Response(JSON.stringify({
      ...BASE,
      aiGateway: {
        models: [{ id: "legacy-provider--m1" }, { id: "codex--gpt-6.3-astra" }],
        providerPriority: ["legacy-provider", "codex"],
      },
      aiGatewayCatalog: {
        providers: [
          { id: "codex", models: [{ id: "codex--gpt-6.3-astra", name: "GPT-6.3", contextWindow: null, fast: false, description: null, effort: null }] },
          { id: "legacy-provider", models: [{ id: "legacy-provider--m1", name: "Legacy M1", contextWindow: null, fast: false, description: null, effort: null }] },
        ],
      },
    }))));
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings();
    const state = store.getSystemPromptSettingsStoreState().state;
    expect(state?.aiGatewayCatalog.providers.map((provider) => provider.id)).toEqual(["codex"]);
    expect(state?.aiGateway).toEqual({
      models: [{ id: "legacy-provider--m1" }, { id: "codex--gpt-6.3-astra" }],
      providerPriority: ["legacy-provider", "codex"],
    });
  });
});
