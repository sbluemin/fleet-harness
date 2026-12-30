import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SystemPromptSettingsState } from "../../features/settings/client/execution-settings.js";

const BASE: SystemPromptSettingsState = {
  modelPool: null,
  modelCatalog: { providers: [] },
  modelLogin: {},
};

const response = (state: SystemPromptSettingsState) => new Response(JSON.stringify(state));

const cleanups: Array<() => void> = [];

async function bindFreshServer(onRequest: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const { bindTestStorage, createFakeServerConnection } = await import("../../core/client/src/runtime/fake-slots.js");
  const { bindFleetForTest } = await import("../../core/client/src/runtime/fleet.js");
  const { createServerStore } = await import("../../core/client/src/runtime/server-store.js");
  const testStorage = bindTestStorage();
  const conn = createFakeServerConnection({ id: "srv-exec-settings", kind: "home", status: "open", onRequest });
  const server = createServerStore({ connection: conn, screenStorage: testStorage.storage });
  const unbindServer = bindFleetForTest(server);
  cleanups.push(() => {
    unbindServer();
    server.dispose();
    testStorage.unbind();
  });
  return server;
}

// 저장 응답 경합은 HTTP 라우트 테스트로 잡히지 않는다. 설정값·실패 복원의 경계를 검증한다.
describe("terminal settings save lifecycle", () => {
  beforeEach(() => {
    vi.resetModules();
    // 모델 풀 저장은 끝나면 목록 갱신을 창 이벤트로 알린다.
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    vi.unstubAllGlobals();
  });

  // 저장 중 들어온 조작은 거절되지 않고 합쳐진다 — 연달아 고르는 것이 정상 사용이라,
  // 두 번째부터 버리면 사용자가 만진 것이 조용히 되돌아간다. 중간 의도는 보내지 않는다.
  it("coalesces in-flight writes and rolls a failure back to the last confirmed value", async () => {
    const pool = (id: string) => ({ models: [{ id }] });
    const writes: { readonly body: unknown; readonly resolve: (response: Response) => void }[] = [];
    const server = await bindFreshServer((_url, init) => {
      if (init?.method !== "PUT") return Promise.resolve(response(BASE));
      const body = (JSON.parse(init.body as string) as { readonly modelPool: unknown }).modelPool;
      return new Promise<Response>((resolve) => { writes.push({ body, resolve }); });
    });
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings(undefined, server);

    const first = store.setSystemPromptSettingsField("modelPool", pool("a"), server);
    await expect(store.setSystemPromptSettingsField("modelPool", pool("b"), server)).resolves.toBe(true);
    await expect(store.setSystemPromptSettingsField("modelPool", pool("c"), server)).resolves.toBe(true);
    // 화면은 기다리지 않는다 — 마지막으로 고른 것이 즉시 선다.
    expect(store.getSystemPromptSettingsStoreState(server).state?.modelPool).toEqual(pool("c"));
    expect(writes).toHaveLength(1);

    writes[0]!.resolve(response({ ...BASE, modelPool: pool("a") }));
    // 큐에 남은 마지막 의도만 이어 나간다 — 버려진 중간값 "b"는 보내지 않는다.
    await vi.waitFor(() => expect(writes).toHaveLength(2));
    expect(writes.map((write) => write.body)).toEqual([pool("a"), pool("c")]);
    writes[1]!.resolve(response({ ...BASE, modelPool: pool("c") }));
    await expect(first).resolves.toBe(true);

    const refused = store.setSystemPromptSettingsField("modelPool", pool("d"), server);
    await vi.waitFor(() => expect(writes).toHaveLength(3));
    writes[2]!.resolve(new Response(JSON.stringify({ error: "model write refused" }), { status: 500 }));
    await expect(refused).resolves.toBe(false);
    expect(store.getSystemPromptSettingsStoreState(server)).toMatchObject({ state: { modelPool: pool("c") }, error: "model write refused" });
    expect(store.getSystemPromptSettingsStoreState(server).savingFields.size).toBe(0);
  });

  it("ignores stale reads after saving and settles cancelled loads", async () => {
    const requestMock = vi.fn().mockResolvedValue(response(BASE));
    const server = await bindFreshServer((path, init) => requestMock(path, init));
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings(undefined, server);
    let resolveRead!: (response: Response) => void;
    requestMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; }));
    const read = store.loadSystemPromptSettings(undefined, server);
    requestMock.mockResolvedValueOnce(response({ ...BASE, modelPool: { models: [] } }));
    await store.setSystemPromptSettingsField("modelPool", { models: [] }, server);
    resolveRead(response(BASE));
    await read;
    expect(store.getSystemPromptSettingsStoreState(server).state?.modelPool).toEqual({ models: [] });
    expect(store.getSystemPromptSettingsStoreState(server).loading).toBe(false);

    const controller = new AbortController();
    requestMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRead = resolve; }));
    const cancelled = store.loadSystemPromptSettings(controller.signal, server);
    controller.abort();
    resolveRead(response(BASE));
    await cancelled;
    expect(store.getSystemPromptSettingsStoreState(server).loading).toBe(false);
    expect(store.getSystemPromptSettingsStoreState(server).state?.modelPool).toEqual({ models: [] });
  });

  it("drops unregistered catalog providers on read while preserving raw modelPool models and priority", async () => {
    const server = await bindFreshServer(() => Promise.resolve(new Response(JSON.stringify({
      ...BASE,
      modelPool: {
        models: [{ id: "legacy-provider--m1" }, { id: "codex--gpt-6.3-astra" }],
        providerPriority: ["legacy-provider", "codex"],
      },
      modelCatalog: {
        providers: [
          { id: "codex", models: [{ id: "codex--gpt-6.3-astra", name: "GPT-6.3", contextWindow: null, fast: false, description: null, effort: null }] },
          { id: "legacy-provider", models: [{ id: "legacy-provider--m1", name: "Legacy M1", contextWindow: null, fast: false, description: null, effort: null }] },
        ],
      },
    }))));
    const store = await import("../../features/settings/client/execution-settings.js");
    await store.loadSystemPromptSettings(undefined, server);
    const state = store.getSystemPromptSettingsStoreState(server).state;
    expect(state?.modelCatalog.providers.map((provider) => provider.id)).toEqual(["codex"]);
    expect(state?.modelPool).toEqual({
      models: [{ id: "legacy-provider--m1" }, { id: "codex--gpt-6.3-astra" }],
      providerPriority: ["legacy-provider", "codex"],
    });
  });
});
