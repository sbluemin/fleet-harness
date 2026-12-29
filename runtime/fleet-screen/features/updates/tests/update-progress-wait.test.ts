import { afterEach, describe, expect, it, vi } from "vitest";
import { bindActiveServerForTest, bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { applyServerObserverStatus, getServerConsoleState } from "../../../core/client/src/integration/store.js";
import { getServerUpdateStore } from "../client/update-progress-store.js";
import type { ObserverStatus } from "../../../core/client/src/integration/types.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const serverId = crypto.randomUUID();
const contract = { contract: { major: 2, minor: 2 }, server: { id: serverId, version: "1.0.0" }, capabilities: ["console-update-v1"] };
const status: ObserverStatus = {
  name: "Target", workspaces: 0, version: "1.0.0", latestVersion: "1.1.0", updateAvailable: true, channel: "stable",
  port: 1, effectivePort: 1, requestedPort: null, portMode: "dynamic", portHonored: true,
  updatePolicy: { installation: "desktop-wsl", manager: "ready", requiresHostRestartAck: true, block: null, operationId: null, offerId: crypto.randomUUID() },
};
const op = { operationId: crypto.randomUUID(), serverId, generation: crypto.randomUUID(), fromVersion: "1.0.0", targetVersion: "1.1.0",
  revision: 1, step: "claimed", executor: "manager", startedAt: new Date().toISOString(), stop: "not-requested" };
const completed = { ...op, step: "completed", revision: 5, observedGeneration: crypto.randomUUID(), observedVersion: "1.1.0", stop: "confirmed" };

function attach(source: "served" | "bundled", onRequest: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  vi.useFakeTimers();
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  const storage = bindTestStorage();
  const connection = createFakeServerConnection({ contract, onRequest, accessPath: "loopback" });
  const fake = createFakeScreenSlots({ connections: [connection], home: connection, screenSource: source });
  const server = createServerStore({ connection, screenStorage: storage.storage });
  cleanup.push(storage.unbind, () => server.dispose(), bindScreenSlotsForTest(fake.slots), bindActiveServerForTest(server));
  applyServerObserverStatus(server, status);
  return { connection, server, updates: getServerUpdateStore(server), reload };
}

describe("target-owned update recovery", () => {
  it("recovers a lost POST by request then operation, waits across a long delegation and verifies the new boot before reloading once", async () => {
    const posts: unknown[] = [];
    const reads: string[] = [];
    let progress: unknown = { state: "running", operation: op };
    const fresh = { ...contract, server: { id: serverId, version: "1.1.0" } };
    const returned = { ...status, version: "1.1.0", updateAvailable: false };
    const { updates, connection, server, reload } = attach("served", (path, init) => {
      if (path.endsWith("/apply")) {
        posts.push(JSON.parse(String(init?.body)));
        if (posts.length === 1) return Response.json({ error: "host_restart_confirmation_required" }, { status: 409 });
        throw new Error("lost after finish");
      }
      if (path.endsWith("/contract")) return Response.json(fresh);
      if (path.endsWith("/status")) return Response.json(returned);
      reads.push(path);
      return Response.json(progress);
    });
    const confirmation = await updates.requestConsoleUpdate();
    expect(confirmation?.remoteAck).toBe(true);
    await updates.requestConsoleUpdate(confirmation!);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(updates.getSnapshot().watching).toBe(true);
    expect(reads[0]).toBe(`/api/v1/updates/progress?requestId=${confirmation!.requestId}`);
    expect(reads.at(-1)).toBe(`/api/v1/updates/progress?operationId=${op.operationId}`);
    expect(posts).toEqual([{ requestId: confirmation!.requestId, offerId: status.updatePolicy!.offerId },
      { requestId: confirmation!.requestId, offerId: status.updatePolicy!.offerId, acknowledgeHostRestart: true }]);
    progress = { state: "idle", operation: { ...op, step: "unconfirmed", revision: 4 } };
    connection.contract.set(fresh);
    applyServerObserverStatus(server, returned);
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot().outcome).toBe("unconfirmed");
    expect(reload).not.toHaveBeenCalled();
    // The new Console can answer before Desktop publishes its final result.
    progress = { state: "idle", operation: { ...completed, step: "unconfirmed", revision: 5, stop: "unknown", reason: "result_unconfirmed" } };
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();
    progress = { state: "completed", operation: { ...completed, revision: 6 } };
    await vi.advanceTimersByTimeAsync(1500);
    expect(updates.getSnapshot().outcome).toBe("completed");
    expect(posts).toHaveLength(2);
    applyServerObserverStatus(server, returned);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps an unconfirmed operation correlated until explicit checks establish a new executable offer", async () => {
    const uncertain = { ...op, revision: 4, step: "unconfirmed", stop: "unknown", reason: "result_unconfirmed",
      observedGeneration: crypto.randomUUID(), observedVersion: status.version };
    let policy: NonNullable<ObserverStatus["updatePolicy"]> = { ...status.updatePolicy!, block: "manager_busy" };
    const { updates, connection } = attach("bundled", path => {
      if (path.endsWith("/contract")) return Response.json(contract);
      if (path.endsWith("/status") || path.endsWith("/check")) return Response.json({ ...status, updatePolicy: policy });
      if (path.endsWith("/apply")) return Response.json({ error: "host_restart_confirmation_required" }, { status: 409 });
      return Response.json({ state: "idle", operation: uncertain });
    });
    // A tab which never initiated this operation must not acquire an active watch.
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ watching: false, outcome: "unconfirmed" });
    updates.dismiss();
    await updates.refresh(true);
    expect(updates.getSnapshot().error).toBe("manager_busy");
    expect(await updates.requestConsoleUpdate()).toBeNull();
    policy = { ...status.updatePolicy!, offerId: crypto.randomUUID() };
    await updates.refresh(true);
    expect(connection.requests.some(r => r.path.endsWith(`?operationId=${op.operationId}`))).toBe(true);
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ watching: false, outcome: null, error: null });
    expect(connection.requests.filter(r => r.path.endsWith("/apply"))).toHaveLength(0);
    expect(await updates.requestConsoleUpdate()).toMatchObject({ offerId: policy.offerId, remoteAck: true });
    const post = connection.requests.find(r => r.path.endsWith("/apply"));
    expect(JSON.parse(String(post?.init?.body))).not.toHaveProperty("acknowledgeHostRestart");
  });

  it("clears an unreported update once the target version answers, and keeps warning at any other version", async () => {
    const left = { ...completed, step: "unconfirmed", stop: "unknown", reason: "result_unconfirmed" };
    let current: object = { ...left, observedVersion: "1.0.0" };
    const { updates, connection } = attach("bundled", () => Response.json({ state: "idle", operation: current }));
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot().outcome).toBe("unconfirmed");
    current = { ...left, revision: 6 };
    connection.contract.set({ ...contract, server: { id: serverId, version: "1.1.0" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ outcome: null, error: null });
  });

  it("releases a delegated watch only for a verified new generation and a separate user attempt", async () => {
    let current = { ...op, step: "unconfirmed", revision: 3, observedGeneration: op.generation, observedVersion: status.version };
    const next = { ...status, updatePolicy: { ...status.updatePolicy!, offerId: crypto.randomUUID() } };
    const { updates, connection } = attach("bundled", path => {
      if (path.endsWith("/apply")) return Response.json({ status: "delegated", operation: op }, { status: 202 });
      if (path.endsWith("/contract")) return Response.json(contract);
      if (path.endsWith("/status") || path.endsWith("/check")) return Response.json(next);
      return Response.json({ state: "idle", operation: current });
    });
    await updates.requestConsoleUpdate();
    await vi.advanceTimersByTimeAsync(0);
    await updates.refresh(true);
    expect(updates.getSnapshot().outcome).toBe("unconfirmed");
    current = { ...current, revision: 4, observedGeneration: crypto.randomUUID() };
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot().outcome).toBe("unconfirmed");
    await updates.refresh(true);
    expect(updates.getSnapshot()).toMatchObject({ watching: false, outcome: null, targetVersion: null });
    expect(connection.requests.filter(r => r.path.endsWith("/apply"))).toHaveLength(1);
  });

  it("allows a fresh legacy confirmation only after checking idle, discovery and release again", async () => {
    const legacy = { ...contract, capabilities: [] };
    const oldStatus = { ...status, updatePolicy: undefined };
    const { updates, connection, server } = attach("bundled", path => {
      if (path.endsWith("/contract")) return Response.json(legacy);
      if (path.endsWith("/apply")) return Response.json({ status: "delegated" }, { status: 202 });
      if (path.endsWith("/progress")) return Response.json({ state: "idle" });
      return Response.json(oldStatus);
    });
    connection.contract.set(legacy);
    applyServerObserverStatus(server, oldStatus);
    await updates.requestConsoleUpdate((await updates.requestConsoleUpdate())!);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(updates.getSnapshot()).toMatchObject({ progress: { state: "idle" }, outcome: "unconfirmed" });
    updates.dismiss();
    await updates.refresh(true);
    expect(connection.requests.map(r => r.path)).toEqual(expect.arrayContaining(["/api/v1/contract", "/api/v1/status", "/api/v1/updates/check"]));
    expect(updates.getSnapshot()).toMatchObject({ watching: false, outcome: null });
    expect(await updates.requestConsoleUpdate()).toMatchObject({ remoteAck: true, requestId: null });
    expect(connection.requests.filter(r => r.path.endsWith("/apply"))).toHaveLength(1);
  });

  it("joins a concurrent operation without accepting another boot's report, a wrong version or a different operation", async () => {
    let result = { ...completed, observedGeneration: op.generation };
    const { updates, reload } = attach("bundled", path => {
      if (path.endsWith("/apply")) return Response.json({ error: "update_already_in_progress", operation: op }, { status: 409 });
      if (path.endsWith("/contract")) return Response.json(contract);
      if (path.endsWith("/status")) return Response.json(status);
      return Response.json({ state: "completed", operation: result });
    });
    await updates.requestConsoleUpdate();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ watching: true, outcome: "unconfirmed", error: "invalid_update_response" });
    result = completed;
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot().error).toBe("version_mismatch");
    result = { ...completed, operationId: crypto.randomUUID() };
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ outcome: "unconfirmed", error: "target_changed", watching: false });
    expect(reload).not.toHaveBeenCalled();
  });

  it("treats a worker preflight as preparation, then reports a verified failure without resending apply", async () => {
    const worker = { ...op, executor: "worker", step: "preparing" };
    let progress: unknown = { state: "running", operation: worker, wait: "update-preflight" };
    const { updates, connection } = attach("bundled", path => path.endsWith("/apply")
      ? Response.json({ status: "accepted", operation: worker }, { status: 202 }) : Response.json(progress));
    await updates.requestConsoleUpdate();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot().preparing).toBe(true);
    progress = { state: "failed", operation: { ...worker, revision: 2, step: "failed", reason: "preflight-timeout" },
      reason: "preflight-timeout", failureStage: "preflight" };
    await vi.advanceTimersByTimeAsync(1500);
    expect(updates.getSnapshot()).toMatchObject({ preparing: false, watching: false, outcome: "failed", progress: { reason: "preflight-timeout" } });
    expect(connection.requests.filter(request => request.path.endsWith("/apply"))).toHaveLength(1);
  });

  it("never downgrades damaged discovery or policy to legacy and stops watching when the target changes", async () => {
    const { updates, connection, server } = attach("served", path => {
      if (path.endsWith("/apply")) return Response.json({ status: "delegated", operation: op }, { status: 202 });
      if (path.endsWith("/status")) return Response.json({ ...status, version: "1.1.0" });
      return Response.json({ state: "idle" });
    });
    connection.contract.set(null);
    expect(await updates.requestConsoleUpdate()).toBeNull();
    connection.contract.set(contract);
    applyServerObserverStatus(server, { ...status, updatePolicy: undefined });
    expect(await updates.requestConsoleUpdate()).toBeNull();
    expect(connection.requests).toHaveLength(0);
    applyServerObserverStatus(server, status);
    await updates.requestConsoleUpdate();
    connection.contract.set({ ...contract, server: { id: crypto.randomUUID(), version: "1.1.0" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ watching: false, error: null, targetVersion: null });
  });

  it("drops the previous failure and late progress when a connection is reassigned, but not on same-id restart", async () => {
    let delayed: ((response: Response) => void) | undefined;
    let count = 0;
    const failure = { state: "failed", operation: { ...op, step: "failed", reason: "install_failed" } };
    const { updates, connection, server } = attach("bundled", path => {
      if (path.endsWith("/status")) return Response.json({ ...status, name: "Replacement", version: "2.0.0", updateAvailable: false });
      if (++count === 1) return Response.json(failure);
      if (count === 2) return new Promise<Response>(resolve => { delayed = resolve; });
      return Response.json({ state: "idle" });
    });
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    connection.contract.set({ ...contract });
    expect(updates.getSnapshot().outcome).toBe("failed");
    updates.hydrateUpdateProgress();
    const replacement = { ...contract, server: { id: crypto.randomUUID(), version: "2.0.0" } };
    connection.contract.set(replacement);
    expect(updates.getSnapshot()).toMatchObject({ progress: null, targetVersion: null, outcome: null });
    await vi.advanceTimersByTimeAsync(0);
    delayed!(Response.json(failure));
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot()).toMatchObject({ watching: false, progress: null, outcome: null, error: null });
    expect(getServerConsoleState(server)).toMatchObject({ updateServerId: replacement.server.id, version: "2.0.0", updateAvailable: false });
  });

  it("does not reload a bundled screen on an external Console update even without an app update slot", () => {
    const { connection, server, reload } = attach("bundled", () => Response.json({}));
    connection.contract.set({ ...contract, server: { id: serverId, version: "1.1.0" } });
    applyServerObserverStatus(server, { ...status, version: "1.1.0" });
    expect(reload).not.toHaveBeenCalled();
  });
});
