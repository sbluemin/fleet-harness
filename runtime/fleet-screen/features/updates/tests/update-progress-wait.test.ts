import { afterEach, describe, expect, it, vi } from "vitest";
import { bindActiveServerForTest, bindScreenSlotsForTest, bindTestStorage, createFakeScreenSlots, createFakeServerConnection } from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore } from "../../../core/client/src/runtime/server-store.js";
import { applyServerObserverStatus } from "../../../core/client/src/integration/store.js";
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

function attach(source: "served" | "bundled", onRequest: (path: string, init?: RequestInit) => Response) {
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
    progress = { state: "completed", operation: completed };
    updates.hydrateUpdateProgress();
    await vi.advanceTimersByTimeAsync(0);
    expect(updates.getSnapshot().outcome).toBe("completed");
    applyServerObserverStatus(server, returned);
    expect(reload).toHaveBeenCalledTimes(1);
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
    expect(updates.getSnapshot()).toMatchObject({ watching: true, error: "invalid_update_response" });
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
    const { updates, connection, server } = attach("served", path => path.endsWith("/apply")
      ? Response.json({ status: "delegated", operation: op }, { status: 202 }) : Response.json({ state: "running", operation: op }));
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
    expect(updates.getSnapshot()).toMatchObject({ watching: false, error: "target_changed" });
  });

  it("does not reload a bundled screen on an external Console update even without an app update slot", () => {
    const { connection, server, reload } = attach("bundled", () => Response.json({}));
    connection.contract.set({ ...contract, server: { id: serverId, version: "1.1.0" } });
    applyServerObserverStatus(server, { ...status, version: "1.1.0" });
    expect(reload).not.toHaveBeenCalled();
  });
});
