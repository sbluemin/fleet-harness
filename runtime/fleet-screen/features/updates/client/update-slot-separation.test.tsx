// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { markServerSettingsBooted } from "../../../core/client/src/runtime/server-boot.js";
import { setServerConsoleState } from "../../../core/client/src/integration/store.js";
import {
  bindTestStorage,
  createFakeScreenSlots,
  createFakeServerConnection,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStoreRegistry } from "../../../core/client/src/runtime/server-store.js";
import { ScreenRuntimeProvider } from "../../../core/client/src/runtime/screen-context.js";
import { createLayoutPolicyStore } from "../../../core/client/src/runtime/layout-policy.js";
import { UpdateNoticeBubble } from "../../../core/client/src/chrome/components/update-notice-bubble.js";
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
    const layout = createLayoutPolicyStore(fake.slots.shell.layout, null);
    cleanups.push(() => servers.disposeAll(), () => layout.dispose());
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
      root!.render(<ScreenRuntimeProvider value={{ slots: fake.slots, servers, layout, storage: storage.storage }}>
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
});
