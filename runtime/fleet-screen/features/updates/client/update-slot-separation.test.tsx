// @vitest-environment jsdom

import { act } from "react";
import { UPDATE_FAILED_CONSOLE_RETURN_MS } from "@fleet-console/protocol/lifecycle/update";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { markServerSettingsBooted } from "../../../core/client/src/runtime/server-boot.js";
import { setServerConsoleState } from "../../../core/client/src/integration/store.js";
import {
  bindActiveServerForTest,
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStoreRegistry } from "../../../core/client/src/runtime/server-store.js";
import { ScreenRuntimeProvider } from "../../../core/client/src/runtime/screen-context.js";
import { UpdateCurtain } from "./update-curtain.js";
import { ConsoleManagementSurface } from "../../../core/client/src/chrome/components/console-management-surface.js";
import { ConsoleUpdateNotice, UpdateNoticeBubble } from "../../../core/client/src/chrome/components/update-notice-bubble.js";
import { getServerUpdateStore } from "./update-progress-store.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const cleanups: Array<() => void> = [];

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("target-bound console update actions", () => {
  it("requires separate consent after a switch and never substitutes this Desktop's WSL tools or another server", async () => {
    const storage = bindTestStorage();
    cleanups.push(storage.unbind);
    const make = (id: string, legacy: boolean) => createFakeServerConnection({
      id, label: id, kind: "remote", accessPath: legacy ? "remote" : "wsl",
      contract: { contract: { major: 2, minor: 2 }, server: { id: crypto.randomUUID(), version: "1.0.0" }, capabilities: legacy ? [] : ["console-update-v1"] },
      onRequest: () => Response.json(legacy ? { error: "update_worker_unavailable", progress: {
        state: "failed", phase: "failed", startedAt: new Date().toISOString(), fromVersion: "1.0.0", targetVersion: "1.1.0",
        reason: "preflight-failed", failureStage: "preflight", description: "DO_NOT_RENDER",
      } } : { error: "manager_unavailable" }, { status: 503 }),
    });
    const wsl = make("Ubuntu", false);
    const other = make("Remote", true);
    const fake = createFakeScreenSlots({ connections: [wsl, other], withManaged: true });
    fake.managed!.targets.set([wsl.id]);
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage.storage });
    cleanups.push(() => servers.disposeAll());
    for (const store of servers.all.get()) {
      markServerSettingsBooted(store);
      setServerConsoleState(store, { version: "1.0.0", channel: "stable", updateAvailable: true, latestVersion: "1.1.0",
        updateServerId: store.connection.contract.get()!.server.id,
        updatePolicy: store.id === wsl.id ? { installation: "desktop-wsl", manager: "ready", requiresHostRestartAck: false,
          block: null, offerId: crypto.randomUUID(), operationId: null } : null });
    }
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const show = (id: string) => act(() => {
      servers.select(id);
      root!.render(<ScreenRuntimeProvider value={{ slots: fake.slots, servers, storage: storage.storage }}>
        <UpdateNoticeBubble store={servers.get(id)!} onDismiss={() => {}} onEscape={() => {}} />
      </ScreenRuntimeProvider>);
    });
    const click = () => act(async () => container!.querySelector<HTMLButtonElement>(".command-band-update-bubble-action")!.click());
    show(other.id);
    await click();
    show(wsl.id);
    await click();
    expect(other.requests).toHaveLength(0);
    expect(wsl.requests).toHaveLength(0);
    await click();
    expect(wsl.requests[0]!.path).toBe("/api/v1/updates/apply");
    expect(JSON.parse(String(wsl.requests[0]!.init?.body))).not.toHaveProperty("acknowledgeHostRestart");
    expect(fake.managed!.openDetailsCalls).toEqual([]);
    expect(getServerUpdateStore(servers.get(wsl.id)!).getSnapshot().error).toBe("manager_unavailable");
    show(other.id);
    await click();
    expect(other.requests).toHaveLength(0);
    await click();
    expect(JSON.parse(String(other.requests[0]!.init?.body))).toEqual({ acknowledgeHostRestart: true });
    expect(container.textContent).toContain(other.id);
    expect(container.textContent).not.toContain("DO_NOT_RENDER");
    expect(getServerUpdateStore(servers.get(other.id)!).getSnapshot().progress?.failureStage).toBe("preflight");
    expect(other.requests).toHaveLength(1);
  });

  it("defers a WSL offer, starts only the failed Console, and requires fresh consent after recovery", async () => {
    const storage = bindTestStorage();
    cleanups.push(storage.unbind);
    const home = createFakeServerConnection();
    const server = { id: crypto.randomUUID(), version: "1.0.0" };
    const policy = { installation: "desktop-wsl", manager: "ready", requiresHostRestartAck: false,
      block: null, offerId: crypto.randomUUID(), operationId: null } as const;
    const retry = { ...policy, offerId: crypto.randomUUID() };
    const operation = { operationId: crypto.randomUUID(), serverId: server.id, generation: crypto.randomUUID(),
      executor: "manager", fromVersion: server.version, targetVersion: "1.2.0", startedAt: new Date().toISOString(),
      step: "stopping", revision: 1, stop: "requested" };
    let recovered = false;
    const wsl = createFakeServerConnection({
      id: "Ubuntu", label: "Ubuntu", kind: "remote", accessPath: "wsl",
      contract: { contract: { major: 2, minor: 2 }, server, capabilities: ["console-update-v1"] },
      onRequest: path => {
        if (path.endsWith("/apply")) return recovered ? Response.json({ error: "target_changed" }, { status: 409 })
          : Response.json({ status: "delegated", operation }, { status: 202 });
        if (path.endsWith("/check")) return Response.json({ updateAvailable: true, latestVersion: "1.2.0", updatePolicy: retry });
        return Response.json(recovered
          ? { state: "failed", operation: { ...operation, revision: 2, step: "failed", reason: "install_failed" } }
          : { state: "running", operation });
      },
    });
    const fake = createFakeScreenSlots({ connections: [home, wsl], withManaged: true, screenSource: "bundled" });
    const managed = fake.managed!;
    managed.targets.set([home.id, wsl.id]);
    const running = { lifecycle: "running", management: "this-desktop", actions: ["restart", "stop"] } as const;
    managed.states.set(new Map([[wsl.id, running]]));
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage.storage });
    const store = servers.get(wsl.id)!;
    servers.select(wsl.id);
    cleanups.push(() => servers.disposeAll(), bindActiveServerForTest(store));
    markServerSettingsBooted(store);
    setServerConsoleState(store, { version: server.version, channel: "stable", updateAvailable: true, latestVersion: "1.1.0",
      updateServerId: server.id, updatePolicy: policy });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<ScreenRuntimeProvider value={{ slots: fake.slots, servers, storage: storage.storage }}>
      <ConsoleUpdateNotice suppressed={false} onEscape={() => {}} />
      <UpdateCurtain store={store} />
      <ConsoleManagementSurface store={store} onClose={() => {}} />
    </ScreenRuntimeProvider>));
    const click = (selector: string) => act(async () => container!.querySelector<HTMLButtonElement>(selector)!.click());
    const confirm = ".command-band-update-bubble .is-primary";
    const apply = () => wsl.requests.filter(req => req.path.endsWith("/apply")).map(req => JSON.parse(String(req.init?.body)));
    // 플러그인·플릿 크롬 알림은 같은 자리에서 상태만 읽는다 — 여기서 지키는 것은 Console 업데이트 요청이다.
    const updateRequests = (connection: typeof wsl) => connection.requests.filter(req => req.path.startsWith("/api/v1/updates/"));
    await click(".command-band-update-bubble .wsl-update-actions button:first-child");
    expect(container.querySelector(confirm)).toBeNull();
    act(() => setServerConsoleState(store, { latestVersion: operation.targetVersion, updatePolicy: { ...policy, offerId: null } }));
    expect(container.querySelector(confirm)).toBeNull();
    const offered = { ...policy, offerId: crypto.randomUUID() };
    act(() => setServerConsoleState(store, { updatePolicy: offered }));
    const pending = container.querySelector<HTMLButtonElement>(confirm)!;
    act(() => {
      servers.select(home.id);
      pending.click();
    });
    act(() => servers.select(wsl.id));
    expect(container.textContent).toContain(operation.targetVersion);
    expect(updateRequests(wsl)).toHaveLength(0);
    // Reopen the same postponed offer in management and explicitly confirm it there.
    await click(".command-band-update-bubble .wsl-update-actions button:first-child");
    expect(container.querySelector(confirm)).toBeNull();
    await click(".console-management .is-primary");
    expect(apply()).toHaveLength(0);
    await click(".console-management .is-primary");
    expect(apply()).toHaveLength(1);
    expect(apply()[0]).toEqual({ offerId: offered.offerId, requestId: expect.any(String) });
    expect(container.querySelector(".update-curtain")).not.toBeNull();
    vi.useFakeTimers();
    act(() => {
      wsl.status.set("reconnecting");
      managed.states.set(new Map([[wsl.id, { ...running, lifecycle: "failed", failure: "install", actions: ["start"] }]]));
    });
    expect(container.querySelector(".update-curtain [role=alert]")).not.toBeNull();
    await click(".update-curtain .wsl-update-actions button:first-child");
    expect(servers.getActive()?.id).toBe(home.id);
    expect(managed.runCalls).toHaveLength(0);
    act(() => servers.select(wsl.id));
    act(() => { vi.advanceTimersByTime(UPDATE_FAILED_CONSOLE_RETURN_MS); });
    expect(getServerUpdateStore(store).getSnapshot().silentPastReturn).toBe(true);
    expect(container.querySelector(".console-management [role=alert]")).not.toBeNull();
    expect(container.querySelector(".console-management [role=status]")).toBeNull();
    await click(".update-curtain .is-primary");
    expect(getServerUpdateStore(store).getSnapshot()).toMatchObject({ silentPastReturn: false, reconnecting: true, watching: true });
    expect(managed.runCalls).toEqual([{ target: wsl.id, action: "start" }]);
    recovered = true;
    await act(async () => {
      managed.states.set(new Map([[wsl.id, running]]));
      wsl.status.set("open");
    });
    expect(getServerUpdateStore(store).getSnapshot().outcome).toBe("failed");
    await click(".command-band-update-bubble-action");
    expect(container.querySelector(confirm)).not.toBeNull();
    expect(apply()).toHaveLength(1);
    await click(confirm);
    expect(apply()).toHaveLength(2);
    expect(apply()[1].offerId).toBe(retry.offerId);
    expect(apply()[1].requestId).not.toBe(apply()[0].requestId);
    expect(updateRequests(home)).toHaveLength(0);
  });
});
