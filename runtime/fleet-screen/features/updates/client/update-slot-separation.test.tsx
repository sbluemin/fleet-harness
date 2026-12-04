// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { observeConsoleVersion } from "../../../core/client/src/integration/console-version.js";
import {
  bindActiveServerForTest,
  bindScreenSlotsForTest,
  bindTestStorage,
  createFakeDeviceStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
  type BoundTestStorage,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createScreenStorage, serverStorageKey } from "../../../core/client/src/runtime/screen-storage.js";
import { createServerStore, createServerStoreRegistry, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { ScreenRuntimeProvider } from "../../../core/client/src/runtime/screen-context.js";
import { createLayoutPolicyStore } from "../../../core/client/src/runtime/layout-policy.js";
import { UpdateNoticeBubble } from "../../../core/client/src/chrome/components/update-notice-bubble.js";
import { UpdateCurtain } from "./update-curtain.js";
import {
  getServerUpdateStore,
  reportUpdateApplyFailure,
  shouldReloadOnServerVersionDrift,
  useUpdateProgress,
  type UpdateProgressSnapshot,
} from "./update-progress-store.js";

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

function makeServer(
  id: string,
  storage: ReturnType<typeof createScreenStorage>,
  onRequest?: (path: string, init?: RequestInit) => Response | Promise<Response>,
): ServerStore {
  const conn = createFakeServerConnection({
    id,
    kind: "remote",
    status: "open",
    ...(onRequest ? { onRequest } : {}),
  });
  const server = createServerStore({ connection: conn, screenStorage: storage });
  cleanups.push(() => server.dispose());
  return server;
}

describe("per-server update progress retain() and UpdateSlot reload boundary (B1)", () => {
  it("isolates retained update state and storage keys per ServerStore", () => {
    const backend = createFakeDeviceStorage();
    const sessionBackend = createFakeDeviceStorage();
    const storage = createScreenStorage({ backend, sessionBackend, coalesceMs: 0 });
    cleanups.push(() => storage.dispose());

    const serverA = makeServer("srv-alpha", storage, () => Response.json({ state: "idle" }));
    const serverB = makeServer("srv-beta", storage, () => Response.json({ state: "idle" }));

    expect(getServerUpdateStore(serverA)).toBe(getServerUpdateStore(serverA));
    expect(getServerUpdateStore(serverA)).not.toBe(getServerUpdateStore(serverB));

    // Server A fails and is acknowledged -> writes only c:srv-alpha:fleet-console.update.seen
    cleanups.push(bindActiveServerForTest(serverA));
    reportUpdateApplyFailure({
      state: "failed",
      phase: "failed",
      startedAt: "2026-12-03T00:00:00Z",
      fromVersion: "1.8.0",
      targetVersion: "1.9.0",
      reason: "preflight-failed",
      failureStage: "preflight",
      description: "Update rejected on alpha",
    });
    expect(getServerUpdateStore(serverA).getSnapshot().outcome).toBe("failed");
    expect(getServerUpdateStore(serverB).getSnapshot().outcome).toBeNull();

    // Server B starts watching independently -> writes only c:srv-beta session keys
    vi.useFakeTimers();
    getServerUpdateStore(serverB).beginUpdateWatch("2.0.0");
    expect(getServerUpdateStore(serverB).getSnapshot().watching).toBe(true);
    expect(getServerUpdateStore(serverA).getSnapshot().watching).toBe(false);
    expect(sessionBackend.map.get(serverStorageKey("srv-beta", "fleet-console.update.stage"))).toBe("stopping");
    expect(sessionBackend.map.has(serverStorageKey("srv-alpha", "fleet-console.update.stage"))).toBe(false);

    getServerUpdateStore(serverA).acknowledgeUpdateOutcome();
    storage.flush();
    expect(backend.map.get(serverStorageKey("srv-alpha", "fleet-console.update.seen"))).toBe("2026-12-03T00:00:00Z");
    expect(backend.map.has("fleet-console.update.seen")).toBe(false);
    expect(backend.map.has(serverStorageKey("srv-beta", "fleet-console.update.seen"))).toBe(false);
  });

  it("suppresses document reload on server version drift when slots.updates is present", async () => {
    vi.useFakeTimers();
    observeConsoleVersion("1.0.0", () => undefined);
    const reloadSpy = vi.fn();
    vi.stubGlobal("location", { reload: reloadSpy });
    cleanups.push(() => vi.unstubAllGlobals());

    const testStorage: BoundTestStorage = bindTestStorage({ coalesceMs: 0 });
    cleanups.push(() => testStorage.unbind());

    const completedPayload = {
      state: "completed",
      phase: "completed",
      startedAt: "2026-12-03T01:00:00Z",
      targetVersion: "99.0.0-drift",
    };

    // Bundled shell (slots.updates !== null): server completion must NOT reload document.
    const desktopSlots = createFakeScreenSlots({ withUpdates: true });
    const unbindDesktopSlots = bindScreenSlotsForTest(desktopSlots.slots);
    cleanups.push(unbindDesktopSlots);
    const desktopServer = makeServer("srv-desktop", testStorage.storage, () => Response.json(completedPayload));
    cleanups.push(bindActiveServerForTest(desktopServer));

    expect(shouldReloadOnServerVersionDrift(true)).toBe(false);
    expect(shouldReloadOnServerVersionDrift(false)).toBe(true);

    getServerUpdateStore(desktopServer).beginUpdateWatch("99.0.0-drift");
    await vi.advanceTimersByTimeAsync(0);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(getServerUpdateStore(desktopServer).getSnapshot().watching).toBe(false);
    expect(testStorage.device.map.get(serverStorageKey("srv-desktop", "fleet-console.update.seen"))).toBe("2026-12-03T01:00:00Z");
    unbindDesktopSlots();

    // Web shell (slots.updates === null): server version drift reloads active tab.
    const webSlots = createFakeScreenSlots({ withUpdates: false });
    cleanups.push(bindScreenSlotsForTest(webSlots.slots));
    const webServer = makeServer("srv-web", testStorage.storage, () => Response.json(completedPayload));
    cleanups.push(bindActiveServerForTest(webServer));

    getServerUpdateStore(webServer).beginUpdateWatch("99.0.0-drift");
    await vi.advanceTimersByTimeAsync(0);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("opens the owner's runtime confirmation instead of self-updating a managed WSL Console", async () => {
    const storage = bindTestStorage();
    cleanups.push(storage.unbind);
    const selfApply = vi.fn(() => Response.json({ status: "delegated" }, { status: 202 }));
    const wsl = createFakeServerConnection({ id: "ubuntu", kind: "remote", status: "open", onRequest: selfApply });
    const fake = createFakeScreenSlots({ connections: [wsl], withManaged: true, withUpdates: true });
    const managed = fake.managed!;
    managed.targets.set([wsl.id]);
    const servers = createServerStoreRegistry({ connections: fake.slots.connections, screenStorage: storage.storage });
    const layout = createLayoutPolicyStore(fake.slots.shell.layout, null);
    cleanups.push(() => servers.disposeAll(), () => layout.dispose(), bindActiveServerForTest(servers.get(wsl.id)!));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<ScreenRuntimeProvider value={{ slots: fake.slots, servers, layout, storage: storage.storage }}>
      <UpdateNoticeBubble kind="console" latestVersion="1.326.2" shellUpdate={{ stage: "idle", version: null, percent: null, failure: null }}
        consoleFolds={false} hasShell onHomeConsole={false} onDismiss={() => {}} onEscape={() => {}} />
    </ScreenRuntimeProvider>));
    const button = container.querySelector<HTMLButtonElement>(".command-band-update-bubble-action")!;
    await act(async () => button.click());
    expect(selfApply).not.toHaveBeenCalled();
    expect(managed.openDetailsCalls).toEqual([wsl.id]);
    expect(getServerUpdateStore(servers.get(wsl.id)!).getSnapshot().watching).toBe(false);

    // The same connection without management stays on its server's ordinary update path.
    act(() => managed.targets.set([]));
    await act(async () => button.click());
    expect(selfApply.mock.calls[0]).toEqual(["/api/v1/updates/apply", expect.objectContaining({ method: "POST" })]);
    expect(managed.openDetailsCalls).toEqual([wsl.id]);
  });

  it("renders real UpdateCurtain from retained per-server state and acknowledges failures on click", () => {
    const testStorage: BoundTestStorage = bindTestStorage({ coalesceMs: 0 });
    cleanups.push(() => testStorage.unbind());

    const server = makeServer("srv-ui", testStorage.storage, () => Response.json({ state: "idle" }));
    cleanups.push(bindActiveServerForTest(server));

    const seen: UpdateProgressSnapshot[] = [];
    function Harness() {
      seen.push(useUpdateProgress());
      return <UpdateCurtain />;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    act(() => { root!.render(<Harness />); });
    expect(container.textContent).toBe("");

    act(() => {
      reportUpdateApplyFailure({
        state: "failed",
        phase: "failed",
        startedAt: "2026-12-03T02:00:00Z",
        fromVersion: "1.8.0",
        targetVersion: "1.9.0",
        reason: "preflight-failed",
        failureStage: "preflight",
        description: "Preflight rejected",
      });
    });

    expect(container.querySelector(".update-outcome--failed")).not.toBeNull();
    expect(container.textContent).toContain("Preflight rejected");

    const dismissBtn = container.querySelector<HTMLButtonElement>(".update-outcome-dismiss");
    expect(dismissBtn).not.toBeNull();
    act(() => { dismissBtn!.click(); });

    expect(container.querySelector(".update-outcome--failed")).toBeNull();
    expect(seen.at(-1)?.outcome).toBeNull();
    expect(testStorage.device.map.get(serverStorageKey("srv-ui", "fleet-console.update.seen"))).toBe("2026-12-03T02:00:00Z");
  });
});
