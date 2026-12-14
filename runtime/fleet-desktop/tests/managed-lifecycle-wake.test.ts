import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { BridgeManagedDetailsChangedEvent } from "../bridge/index.js";
import { HOME_CONNECTION_ID, createConnectionRegistry } from "../src/connection-registry.js";
import { createDesktopState } from "../src/desktop-state.js";
import { createDeviceStorage } from "../src/device-storage.js";
import {
  createManagedLifecycleBridge,
  createManagedWslPort,
  type ManagedProofState,
  type ManagedWakeEvent,
  type ManagedWslPort,
  type ManagedWslTargetSnapshot,
  type PowerMonitorLike,
  type WslConsoleManagerLike,
} from "../src/managed-lifecycle-bridge.js";
import { createChromeBridgeHandlers } from "../src/browser-chrome-bridge/handlers.js";
import { createOwnScreenController, toBridgeAppUpdateState } from "../src/own-screen-controller.js";
import type { WslConsoleView } from "../src/wsl-console-manager.js";

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-managed-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeStubWslPort(overrides: Partial<ManagedWslPort> = {}): ManagedWslPort {
  return {
    list: async () => [],
    run: async () => null,
    distros: async () => [],
    inspect: async () => { throw new Error("wsl_unavailable"); },
    add: () => { throw new Error("wsl_unavailable"); },
    checkTools: async () => [],
    takeOver: async () => { throw new Error("wsl_unavailable"); },
    maintenance: async () => { throw new Error("wsl_unavailable"); },
    remove: async () => false,
    ...overrides,
  };
}

const FP_A = "4E65DB042A0B820A0833F016ADAD49B03D7DB5BC43100696AD023A77B647E325";

function createFakePowerMonitor() {
  const listeners = new Set<() => void>();
  const powerMonitor: PowerMonitorLike = {
    on(_event, listener) {
      listeners.add(listener);
    },
    removeListener(_event, listener) {
      listeners.delete(listener);
    },
  };
  return {
    powerMonitor,
    triggerResume() {
      for (const listener of [...listeners]) listener();
    },
  };
}

describe("managed lifecycle adjudication (shell.managedRun) and connections.wake", () => {
  it("refuses remote and unknown targets without touching supervisor or WSL managers", async () => {
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: "http://127.0.0.1:4173", label: "Home" });
    const remote = registry.upsertRemote({
      origin: "https://100.84.12.7:6768",
      hostname: "100.84.12.7",
      port: 6768,
      fingerprint: FP_A,
      label: "Remote Studio",
      approved: true,
    }).connection;

    const homeRun = vi.fn(async () => "http://127.0.0.1:4174");
    const wslRun = vi.fn(async () => "http://127.0.0.1:5174");
    const wakes: ManagedWakeEvent[] = [];

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedHome: {
        state: async () => ({ management: "this-desktop", lifecycle: "running", identityProven: true }),
        run: homeRun,
      },
      managedWsl: makeStubWslPort({
        list: async () => [],
        run: wslRun,
      }),
      emitWake: (ev) => wakes.push(ev),
    });

    // Remote server target MUST be rejected immediately
    expect(await lifecycle.run(remote.id, "restart")).toEqual({ ok: false, reason: "not_managed" });
    expect(await lifecycle.run(remote.id, "start")).toEqual({ ok: false, reason: "not_managed" });
    expect(await lifecycle.run(remote.id, "stop")).toEqual({ ok: false, reason: "not_managed" });
    // Unknown / forged URL-like targets MUST be rejected immediately
    expect(await lifecycle.run("unknown-id", "restart")).toEqual({ ok: false, reason: "not_managed" });
    expect(await lifecycle.run("http://127.0.0.1:4173", "restart")).toEqual({ ok: false, reason: "not_managed" });
    // Stopping home Console is never allowed via in-window action
    expect(await lifecycle.run(HOME_CONNECTION_ID, "stop")).toEqual({ ok: false, reason: "action_not_allowed" });

    expect(homeRun).not.toHaveBeenCalled();
    expect(wslRun).not.toHaveBeenCalled();
    expect(wakes).toEqual([]);
    lifecycle.dispose();
  });

  it("refuses home restart when fresh supervisor proof says slot is owned by another desktop or CLI", async () => {
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: "http://127.0.0.1:4173" });
    let homeState: ManagedProofState = { management: "other-desktop", lifecycle: null, identityProven: false };
    const homeRun = vi.fn(async () => "http://127.0.0.1:4174");

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedHome: {
        state: async () => homeState,
        run: homeRun,
      },
      emitWake: () => {},
    });

    expect(await lifecycle.run(HOME_CONNECTION_ID, "restart")).toEqual({ ok: false, reason: "action_not_allowed" });
    homeState = { management: "cli", lifecycle: null, identityProven: true };
    expect(await lifecycle.run(HOME_CONNECTION_ID, "restart")).toEqual({ ok: false, reason: "action_not_allowed" });
    expect(homeRun).not.toHaveBeenCalled();
    lifecycle.dispose();
  });

  it("emits connections.wake on powerMonitor resume, network online, and ALL 3 managed server restart cases (update, lifecycle command, self-recovery)", async () => {
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: "http://127.0.0.1:4173" });

    const pm = createFakePowerMonitor();
    const wakes: ManagedWakeEvent[] = [];
    const targetUpdates: Array<readonly string[]> = [];

    let wslViews: ManagedWslTargetSnapshot[] = [
      {
        key: "ubuntu-1",
        label: "Ubuntu",
        origin: "http://127.0.0.1:5100",
        state: { management: "this-desktop", lifecycle: "running", identityProven: true },
      },
    ];

    const lifecycle = createManagedLifecycleBridge({
      registry,
      powerMonitor: pm.powerMonitor,
      managedHome: {
        state: async () => ({ management: "this-desktop", lifecycle: "running", identityProven: true }),
        run: async () => "http://127.0.0.1:4174",
      },
      managedWsl: makeStubWslPort({
        list: async () => wslViews,
        run: async (_key, action) => {
          if (action === "stop") {
            wslViews = [{
              key: "ubuntu-1",
              label: "Ubuntu",
              origin: null,
              state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
            }];
            return null;
          }
          wslViews = [{
            key: "ubuntu-1",
            label: "Ubuntu",
            origin: "http://127.0.0.1:5101",
            state: { management: "this-desktop", lifecycle: "running", identityProven: true },
          }];
          return "http://127.0.0.1:5101";
        },
      }),
      emitWake: (ev) => wakes.push(ev),
      emitManagedTargetsChanged: (targets) => targetUpdates.push(targets),
    });

    await lifecycle.syncManagedWsl();
    const wslConn = registry.findByManagedKey("ubuntu-1")!;
    expect(wslConn).not.toBeNull();
    expect(targetUpdates.at(-1)).toEqual([HOME_CONNECTION_ID, wslConn.id]);

    // 1. powerMonitor resume -> global wake("resume")
    pm.triggerResume();
    expect(wakes.at(-1)).toEqual({ reason: "resume" });

    // 2. OS network online -> global wake("online")
    lifecycle.notifyNetworkOnline();
    expect(wakes.at(-1)).toEqual({ reason: "online" });

    // 3a. Managed server restart case 1: lifecycle command restart (home & WSL)
    expect(await lifecycle.run(HOME_CONNECTION_ID, "restart")).toEqual({ ok: true });
    expect(registry.get(HOME_CONNECTION_ID)?.origin).toBe("http://127.0.0.1:4174");
    expect(wakes.at(-1)).toEqual({ reason: "online", id: HOME_CONNECTION_ID });

    expect(await lifecycle.run(wslConn.id, "restart")).toEqual({ ok: true });
    expect(registry.get(wslConn.id)?.origin).toBe("http://127.0.0.1:5101");
    expect(wakes.at(-1)).toEqual({ reason: "online", id: wslConn.id });

    // 3b. Managed server restart case 2: update restart (home & WSL)
    lifecycle.notifyHomeRecovered("http://127.0.0.1:4175", "update");
    expect(registry.get(HOME_CONNECTION_ID)?.origin).toBe("http://127.0.0.1:4175");
    expect(wakes.at(-1)).toEqual({ reason: "online", id: HOME_CONNECTION_ID });

    lifecycle.notifyManagedServerRecovered(wslConn.id, "http://127.0.0.1:5102", "update");
    expect(wakes.at(-1)).toEqual({ reason: "online", id: wslConn.id });

    // 3c. Managed server restart case 3: sidecar self-recovery (home & WSL watch detecting stopped -> running)
    lifecycle.notifyHomeRecovered("http://127.0.0.1:4176", "self-recovery");
    expect(registry.get(HOME_CONNECTION_ID)?.origin).toBe("http://127.0.0.1:4176");
    expect(wakes.at(-1)).toEqual({ reason: "online", id: HOME_CONNECTION_ID });

    // Simulate WSL dropping then coming back on a new port without an explicit lifecycle command
    wslViews = [{
      key: "ubuntu-1",
      label: "Ubuntu",
      origin: null,
      state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
    }];
    await lifecycle.syncManagedWsl();
    const wakesBeforeWslRecover = wakes.length;

    wslViews = [{
      key: "ubuntu-1",
      label: "Ubuntu",
      origin: "http://127.0.0.1:5109",
      state: { management: "this-desktop", lifecycle: "running", identityProven: true },
    }];
    await lifecycle.syncManagedWsl();
    expect(wakes.length).toBe(wakesBeforeWslRecover + 1);
    expect(wakes.at(-1)).toEqual({ reason: "online", id: wslConn.id });

    lifecycle.dispose();
  });

  it("gates managed details, permissions, and WSL add/takeover/update/remove by main proof without leaking origins", async () => {
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: "http://127.0.0.1:4173", label: "This computer" });
    const remote = registry.upsertRemote({
      origin: "https://100.84.12.7:6768",
      hostname: "100.84.12.7",
      port: 6768,
      fingerprint: FP_A,
      label: "Remote Studio",
      approved: true,
    }).connection;

    const detailEvents: BridgeManagedDetailsChangedEvent[] = [];
    const permissionCalls: string[] = [];
    const wakes: ManagedWakeEvent[] = [];
    const removedConnections: string[] = [];
    const takeOverSpy = vi.fn(async (_key: string) => "http://127.0.0.1:5201");
    const updateSpy = vi.fn(async (_key: string) => "http://127.0.0.1:5202");
    const removeSpy = vi.fn(async (_key: string) => true);

    let wslViews: ManagedWslTargetSnapshot[] = [];
    let failWslList = false;

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedHome: {
        state: async () => ({ management: "this-desktop", lifecycle: "running", identityProven: true }),
        run: async () => "http://127.0.0.1:4173",
        version: () => "1.325.0",
        permissions: () => ({ screenRecording: "granted", accessibility: "denied" }),
      },
      managedWsl: {
        list: async () => {
          if (failWslList) throw new Error("wsl_list_failed");
          return wslViews;
        },
        run: async () => "http://127.0.0.1:5200",
        distros: async () => [{ name: "Ubuntu-24.04", version: 2, running: true, managed: false }],
        inspect: async (distro) => ({
          distro,
          user: "dev",
          runtime: "ready",
          missingTools: [],
          existing: "cli",
          ownFleet: true,
        }),
        add: async (distro) => {
          wslViews = [{
            key: "wsl-ubuntu",
            label: distro,
            origin: "http://127.0.0.1:5200",
            version: "1.324.0",
            state: { management: "cli", lifecycle: "running", identityProven: true },
            detail: { takeover: true },
          }];
          return "wsl-ubuntu";
        },
        checkTools: async () => [],
        takeOver: async (key) => {
          const next = await takeOverSpy(key);
          wslViews = [{
            key: "wsl-ubuntu",
            label: "Ubuntu-24.04",
            origin: next,
            version: "1.324.0",
            state: { management: "this-desktop", lifecycle: "running", identityProven: true },
            detail: {
              maintenance: { kind: "migrate-legacy", installed: "1.324.0", target: "1.325.0" },
            },
          }];
          return next;
        },
        maintenance: async (key) => {
          const next = await updateSpy(key);
          wslViews = [{
            key: "wsl-ubuntu",
            label: "Ubuntu-24.04",
            origin: next,
            version: "1.325.0",
            state: { management: "this-desktop", lifecycle: "running", identityProven: true },
          }];
          return next;
        },
        remove: async (key) => {
          const ok = await removeSpy(key);
          if (ok) wslViews = [];
          return ok;
        },
      },
      requestPermission: (kind) => {
        permissionCalls.push(kind);
        return true;
      },
      confirmUnmanage: async () => true,
      emitWake: (ev) => wakes.push(ev),
      emitManagedDetailsChanged: (ev) => detailEvents.push(ev),
      onManagedConnectionRemoved: (id) => removedConnections.push(id),
    });

    // Remote targets are refused for details, permission, takeover, update, and remove.
    expect(await lifecycle.getDetails(remote.id)).toBeNull();
    expect(lifecycle.requestPermission(remote.id, "screen-recording")).toEqual({ ok: false });
    expect(await lifecycle.takeOver(remote.id)).toEqual({ ok: false, reason: "not_managed" });
    expect(await lifecycle.maintenance(remote.id, "migrate-legacy")).toEqual({ ok: false, reason: "not_managed" });
    expect(await lifecycle.remove(remote.id)).toEqual({ ok: false, reason: "not_managed" });
    expect(permissionCalls).toEqual([]);

    // Home details omit internal origin/host/port while preserving permissions & version.
    const homeDetails = await lifecycle.getDetails(HOME_CONNECTION_ID);
    expect(homeDetails).not.toBeNull();
    expect(homeDetails?.permissions).toEqual({ screenRecording: "granted", accessibility: "denied" });
    expect(JSON.stringify(homeDetails)).not.toContain("127.0.0.1");
    expect(JSON.stringify(homeDetails)).not.toContain("4173");
    expect(lifecycle.requestPermission(HOME_CONNECTION_ID, "accessibility")).toEqual({ ok: true });
    expect(permissionCalls).toEqual(["accessibility"]);

    // WSL list -> inspect -> add -> takeover -> update -> remove (refused while this-desktop running, allowed once stopped)
    expect(await lifecycle.wslList()).toEqual({
      ok: true,
      distros: [{ name: "Ubuntu-24.04", version: 2, running: true, managed: false }],
    });
    const inspected = await lifecycle.wslInspect("Ubuntu-24.04");
    expect(inspected.ok).toBe(true);
    const added = await lifecycle.wslAdd("Ubuntu-24.04");
    expect(added.ok).toBe(true);
    if (!added.ok) throw new Error("expected wslAdd to succeed");
    const targetId = added.target;

    // CLI-managed running WSL offers takeover & removable, and never leaks 127.0.0.1 / 5200.
    const initialDetails = await lifecycle.getDetails(targetId);
    expect(initialDetails?.takeover).toBe(true);
    expect(initialDetails?.removable).toBe(true);
    expect(JSON.stringify(initialDetails)).not.toContain("127.0.0.1");
    expect(JSON.stringify(initialDetails)).not.toContain("5200");

    // Takeover succeeds and exposes update; running this-desktop refuses remove.
    expect(await lifecycle.takeOver(targetId)).toEqual({ ok: true });
    expect(takeOverSpy).toHaveBeenCalledWith("wsl-ubuntu");
    expect(await lifecycle.remove(targetId)).toEqual({ ok: false, reason: "not_removable" });
    expect(removeSpy).not.toHaveBeenCalled();

    // Update succeeds and wakes target; subsequent update without pending update is refused.
    expect(await lifecycle.maintenance(targetId, "migrate-legacy")).toEqual({ ok: true });
    expect(updateSpy).toHaveBeenCalledWith("wsl-ubuntu");
    expect(await lifecycle.maintenance(targetId, "migrate-legacy")).toEqual({ ok: false, reason: "no_update" });
    expect(wakes.at(-1)).toEqual({ reason: "online", id: targetId });

    // Transient WSL list failure keeps registry target and cached details, and rejects actions cleanly.
    const runningDetails = await lifecycle.getDetails(targetId);
    expect(runningDetails?.lifecycle).toBe("running");
    const detailCountBeforeFailure = detailEvents.length;
    failWslList = true;
    await lifecycle.syncManagedWsl();
    expect(registry.get(targetId)?.origin).toBe("http://127.0.0.1:5202");
    expect(detailEvents).toHaveLength(detailCountBeforeFailure);
    expect(await lifecycle.getDetails(targetId)).toEqual(runningDetails);
    expect(await lifecycle.remove(targetId)).toEqual({ ok: false, reason: "managed_remove_failed" });
    expect(removeSpy).not.toHaveBeenCalled();
    expect(await lifecycle.run(targetId, "stop")).toEqual({ ok: false, reason: "managed_run_failed" });
    expect(await lifecycle.takeOver(targetId)).toEqual({ ok: false, reason: "managed_takeover_failed" });
    expect(await lifecycle.maintenance(targetId, "migrate-legacy")).toEqual({ ok: false, reason: "managed_update_failed" });
    failWslList = false;

    // Once stopped, remove succeeds and emits null details.
    wslViews = [{
      key: "wsl-ubuntu",
      label: "Ubuntu-24.04",
      origin: null,
      version: "1.325.0",
      state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
    }];
    expect(await lifecycle.remove(targetId)).toEqual({ ok: true });
    expect(removeSpy).toHaveBeenCalledWith("wsl-ubuntu");
    expect(detailEvents.at(-1)).toEqual({ target: targetId, details: null });
    expect(removedConnections).toEqual([targetId]);

    lifecycle.dispose();
  });

  it("maps ShellUpdateSnapshot states cleanly onto BridgeAppUpdateState", () => {
    expect(toBridgeAppUpdateState({ stage: "idle", version: null, percent: null, failure: null })).toEqual({ phase: "idle" });
    expect(toBridgeAppUpdateState({ stage: "available", version: "0.50.0", percent: null, failure: null })).toEqual({ phase: "available", version: "0.50.0" });
    expect(toBridgeAppUpdateState({ stage: "downloading", version: "0.50.0", percent: 42, failure: null })).toEqual({ phase: "downloading", version: "0.50.0", progress: 42 });
    expect(toBridgeAppUpdateState({ stage: "ready", version: "0.50.0", percent: 100, failure: null })).toEqual({ phase: "ready", version: "0.50.0" });
    expect(toBridgeAppUpdateState({ stage: "error", version: null, percent: null, failure: "download" })).toEqual({ phase: "failed", reason: "download" });
  });

  it("wires every WslConsoleManager action through createManagedWslPort into own-screen shell.managedWsl* handlers", async () => {
    const dir = makeTempDir();
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: "http://127.0.0.1:4173", label: "This computer" });

    let registeredViews: WslConsoleView[] = [];
    const distros = [
      { name: "Ubuntu-26.04", version: 2 as const, running: false, managed: false },
      { name: "fleet-wsl1-test", version: 1 as const, running: true, managed: false },
    ];

    const distrosSpy = vi.fn(async () => distros);
    const inspectSpy = vi.fn(async (distro: string) => ({
      distro,
      user: "fleetuser",
      version: distro === "fleet-wsl1-test" ? (1 as const) : (2 as const),
      runtime: "ready" as const,
      runtimeDirectory: "/home/fleetuser/.fleet-dev/12345678/desktop/runtime",
      missingTools: [] as readonly string[],
      existing: "cli" as const,
      ownFleet: true,
    }));
    const addSpy = vi.fn((distro: string) => {
      registeredViews = [{
        key: "wsl-key-test",
        distro,
        origin: "http://127.0.0.1:5300",
        version: "1.324.0",
        management: "cli",
        lifecycle: "running",
        phase: null,
        phaseStartedAt: null,
        missingTools: null,
        identityProven: true,
        installing: false,
        failure: null,
        takeover: true,
        update: null,
        updating: false,
      }];
      return { id: "wsl-key-test" };
    });
    const checkToolsSpy = vi.fn(async (_key: string) => [] as readonly string[]);
    const startSpy = vi.fn(async (_key: string) => "http://127.0.0.1:5301");
    const restartSpy = vi.fn(async (_key: string) => "http://127.0.0.1:5302");
    const stopSpy = vi.fn(async (_key: string) => {
      registeredViews = registeredViews.map((v) => ({
        ...v,
        origin: null,
        lifecycle: "stopped",
        identityProven: false,
      }));
    });
    const takeOverSpy = vi.fn(async (_key: string) => {
      registeredViews = registeredViews.map((v) => ({
        ...v,
        management: "this-desktop",
        takeover: false,
        maintenance: { kind: "migrate-legacy", installed: "1.324.0", target: "1.325.0" },
        update: {
          node: { installed: "22.14.0", target: "22.15.0" },
          console: { installed: "1.324.0", target: "1.325.0" },
        },
      }));
      return "http://127.0.0.1:5303";
    });
    const updateSpy = vi.fn(async (_key: string) => {
      registeredViews = registeredViews.map((v) => ({
        ...v,
        version: "1.325.0",
        update: null,
      }));
      return "http://127.0.0.1:5304";
    });
    const removeSpy = vi.fn(async (_key: string) => {
      registeredViews = [];
      return true;
    });

    const fakeWslManager: WslConsoleManagerLike = {
      list: async () => registeredViews,
      distros: distrosSpy,
      inspect: inspectSpy,
      add: addSpy,
      checkTools: checkToolsSpy,
      start: startSpy,
      restart: restartSpy,
      stop: stopSpy,
      takeOver: takeOverSpy,
      update: updateSpy,
      remove: removeSpy,
    };

    // Every ManagedWslPort method must be wired (fails immediately if any method is omitted).
    const wslPort = createManagedWslPort(fakeWslManager);
    const requiredPortKeys: ReadonlyArray<keyof ManagedWslPort> = [
      "list",
      "run",
      "distros",
      "inspect",
      "add",
      "checkTools",
      "takeOver",
      "maintenance",
      "remove",
    ];
    for (const key of requiredPortKeys) {
      expect(typeof wslPort[key], `createManagedWslPort missing ${key}`).toBe("function");
    }

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedWsl: wslPort,
      emitWake: () => {},
    });

    const chromeBundle = createChromeBridgeHandlers({
      resolver: { find: () => null },
      pageEvents: { emitPresentationChanged: () => {}, emitHostRequest: () => {}, emitAttachment: () => {} },
      lang: () => "en",
    });

    const controller = createOwnScreenController({
      platform: "win32",
      appVersion: "0.50.0",
      initialLocale: "en",
      deviceStorage: createDeviceStorage(path.join(dir, "device-storage.json")),
      desktopState: createDesktopState(path.join(dir, "desktop-state.json")),
      openExternal: async () => undefined,
      getWindow: () => null,
      chrome: chromeBundle,
      connections: {
        registry,
        relay: { cancelRelay: () => false },
        joinExecutor: {
          add: async () => ({ ok: false, reason: "unreachable" }),
          join: async () => ({ kind: "unreachable", retryAfterMs: null }),
          setClosed: () => ({ ok: true }),
          rename: async () => ({ ok: true }),
          forget: async () => ({ ok: true }),
        },
        socketRelay: {
          socketOpen: async () => ({ ok: false, kind: "unreachable", code: "unavailable" }),
          socketSend: () => ({ ok: false }),
          socketAck: () => ({ ok: true }),
          socketClose: () => ({ ok: true }),
          closeForConnection: () => {},
          closeForSender: () => {},
          activeSocketCount: () => 0,
          dispose: () => {},
        },
        managedLifecycle: lifecycle,
      },
    });

    const mainCaller = { sender: null, role: "main" as const, windowId: "win-main", surface: null };
    try {
      // 1. shell.managedWslList surfaces listing failures separately from an empty list, and succeeds read-only.
      distrosSpy.mockRejectedValueOnce(new Error("wsl_list_failed"));
      expect(await controller.handlers["shell.managedWslList"]({}, mainCaller)).toEqual({
        ok: false,
        error: "failed",
      });
      const listed = await controller.handlers["shell.managedWslList"]({}, mainCaller);
      expect(listed).toEqual({ ok: true, distros });
      expect(distrosSpy).toHaveBeenCalledTimes(2);
      expect(inspectSpy).not.toHaveBeenCalled();
      expect(addSpy).not.toHaveBeenCalled();
      expect(startSpy).not.toHaveBeenCalled();
      expect(takeOverSpy).not.toHaveBeenCalled();

      // 2. shell.managedWslInspect reaches manager.inspect and strips non-contract version field.
      const inspected = await controller.handlers["shell.managedWslInspect"](
        { distro: "fleet-wsl1-test" },
        mainCaller,
      );
      expect(inspectSpy).toHaveBeenCalledWith("fleet-wsl1-test");
      expect(inspected).toEqual({
        ok: true,
        inspection: {
          distro: "fleet-wsl1-test",
          user: "fleetuser",
          runtime: "ready",
          runtimeDirectory: "/home/fleetuser/.fleet-dev/12345678/desktop/runtime",
          missingTools: [],
          existing: "cli",
          ownFleet: true,
        },
      });

      // 3. shell.managedWslAdd reaches manager.add and registers the target in registry.
      const added = await controller.handlers["shell.managedWslAdd"](
        { distro: "fleet-wsl1-test" },
        mainCaller,
      );
      expect(addSpy).toHaveBeenCalledWith("fleet-wsl1-test");
      expect(added.ok).toBe(true);
      if (!added.ok) throw new Error("expected wslAdd to succeed");
      const targetId = added.target;

      // 4. shell.managedGetDetails + takeOver + update + run(stop) + remove all reach manager via port.
      const details = await controller.handlers["shell.managedGetDetails"]({ target: targetId }, mainCaller);
      expect(details.details?.takeover).toBe(true);
      expect(details.details?.version).toBe("1.324.0");
      expect(JSON.stringify(details)).not.toContain("127.0.0.1");

      expect(await controller.handlers["shell.managedCheckTools"]({ target: targetId }, mainCaller)).toEqual({
        ok: true,
        missingTools: [],
      });
      expect(checkToolsSpy).toHaveBeenCalledWith("wsl-key-test");

      expect(await controller.handlers["shell.managedTakeOver"]({ target: targetId }, mainCaller)).toEqual({ ok: true });
      expect(takeOverSpy).toHaveBeenCalledWith("wsl-key-test");

      expect(await controller.handlers["shell.managedMaintenance"]({ target: targetId, kind: "migrate-legacy" }, mainCaller)).toEqual({ ok: true });
      expect(updateSpy).toHaveBeenCalledWith("wsl-key-test", { kind: "migrate-legacy" });

      expect(await controller.handlers["shell.managedRun"]({ target: targetId, action: "stop" }, mainCaller)).toEqual({ ok: true });
      expect(stopSpy).toHaveBeenCalledWith("wsl-key-test");

      expect(await controller.handlers["shell.managedRemove"]({ target: targetId }, mainCaller)).toEqual({ ok: true });
      expect(removeSpy).toHaveBeenCalledWith("wsl-key-test");
    } finally {
      controller.dispose();
      lifecycle.dispose();
    }
  });

  it("does not emit a stale snapshot when two delayed list() calls overlap (serialization + revision)", async () => {
    const registry = createConnectionRegistry();
    const events: BridgeManagedDetailsChangedEvent[] = [];

    let resolveFirst!: (views: readonly ManagedWslTargetSnapshot[]) => void;
    let listCallCount = 0;

    const stoppedView: ManagedWslTargetSnapshot = {
      key: "wsl-race",
      label: "Ubuntu",
      origin: null,
      phase: null,
      phaseStartedAt: null,
      missingTools: null,
      state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
    };
    const installingView: ManagedWslTargetSnapshot = {
      key: "wsl-race",
      label: "Ubuntu",
      origin: null,
      phase: "installing",
      phaseStartedAt: 1000,
      missingTools: null,
      state: { management: "this-desktop", lifecycle: "starting", identityProven: false },
      detail: { installing: true },
    };
    const failedView: ManagedWslTargetSnapshot = {
      key: "wsl-race",
      label: "Ubuntu",
      origin: null,
      phase: null,
      phaseStartedAt: null,
      missingTools: null,
      state: { management: "this-desktop", lifecycle: "failed", identityProven: false },
      detail: { failure: "download" },
    };

    let shouldFailList = false;
    let rejectDeferredFail: ((error: Error) => void) | null = null;
    let recoveredAfterFail = false;
    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedWsl: makeStubWslPort({
        list: () => {
          if (shouldFailList) {
            return new Promise((_resolve, reject) => {
              rejectDeferredFail = reject;
            });
          }
          if (recoveredAfterFail) return Promise.resolve([stoppedView]);
          listCallCount += 1;
          if (listCallCount === 1) return Promise.resolve([stoppedView]);
          if (listCallCount === 2) {
            return new Promise((resolve) => {
              resolveFirst = resolve;
            });
          }
          return Promise.resolve([failedView]);
        },
      }),
      emitWake: () => {},
      emitManagedDetailsChanged: (ev) => events.push(ev),
    });

    try {
      // Seed initial stopped registration.
      await lifecycle.syncManagedWsl();
      const targetId = registry.findByManagedKey("wsl-race")!.id;
      events.length = 0;

      // Two syncs overlap: sync1 starts while installing (slow list), sync2 triggers after failure.
      const sync1 = lifecycle.syncManagedWsl();
      const sync2 = lifecycle.syncManagedWsl();

      // Serialized: list() #3 must NOT be invoked while list() #2 is still in flight.
      expect(listCallCount).toBe(2);

      resolveFirst([installingView]);
      await Promise.all([sync1, sync2]);

      expect(listCallCount).toBe(3);
      const latest = events.at(-1)?.details;
      expect(latest?.target).toBe(targetId);
      expect(latest?.lifecycle).toBe("failed");
      expect(latest?.phase).toBeNull();
      expect(latest?.failure).toBe("download");
      expect(latest?.installing).toBe(false);
      // Revisions must be strictly increasing for every emitted snapshot.
      const revisions = events.map((ev) => ev.details?.revision ?? -1);
      expect(revisions.length).toBe(2);
      expect(revisions[1]!).toBeGreaterThan(revisions[0]!);

      // List failure (4744d84e invariant) preserves cached state, emits nothing, and still drains queued sync waiters.
      const beforeFailCount = events.length;
      shouldFailList = true;
      const failingSync = lifecycle.syncManagedWsl();
      const queuedAfterFail = lifecycle.syncManagedWsl();
      shouldFailList = false;
      recoveredAfterFail = true;
      rejectDeferredFail!(new Error("wsl_list_failed"));
      await failingSync;
      // Failing pass itself must not have mutated state before the queued recovery pass finishes.
      await queuedAfterFail;
      expect(events.length).toBe(beforeFailCount + 1);
      expect(lifecycle.cachedDetails(targetId)?.lifecycle).toBe("stopped");
      expect(lifecycle.cachedDetails(targetId)?.failure).toBeNull();
    } finally {
      lifecycle.dispose();
    }
  });

  it("emits failed details with failure reason before run() returns on start failure", async () => {
    const registry = createConnectionRegistry();
    const events: BridgeManagedDetailsChangedEvent[] = [];
    let currentView: ManagedWslTargetSnapshot = {
      key: "wsl-fail",
      label: "Ubuntu",
      origin: null,
      phase: null,
      phaseStartedAt: null,
      missingTools: null,
      state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
    };

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedWsl: makeStubWslPort({
        list: async () => [currentView],
        run: async () => {
          currentView = {
            ...currentView,
            state: { management: "this-desktop", lifecycle: "failed", identityProven: false },
            detail: { failure: "download" },
          };
          throw new Error("wsl_console_download");
        },
      }),
      emitWake: () => {},
      emitManagedDetailsChanged: (ev) => events.push(ev),
    });

    try {
      await lifecycle.syncManagedWsl();
      const targetId = registry.findByManagedKey("wsl-fail")!.id;
      events.length = 0;

      const result = await lifecycle.run(targetId, "start");
      expect(result).toEqual({ ok: false, reason: "managed_run_failed" });
      // By the time run() resolves with { ok: false }, failed+failure details MUST already be emitted.
      expect(events.at(-1)?.details).toMatchObject({
        target: targetId,
        lifecycle: "failed",
        phase: null,
        failure: "download",
      });
    } finally {
      lifecycle.dispose();
    }
  });

  it("returns cached details immediately from getDetails and refreshes in background", async () => {
    const registry = createConnectionRegistry();
    const events: BridgeManagedDetailsChangedEvent[] = [];
    let listCalls = 0;
    let resolveBackgroundList!: (views: readonly ManagedWslTargetSnapshot[]) => void;

    const initialView: ManagedWslTargetSnapshot = {
      key: "wsl-cache",
      label: "Ubuntu",
      origin: null,
      version: "1.338.0",
      phase: null,
      phaseStartedAt: null,
      missingTools: ["make", "g++"],
      state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
    };
    const refreshedView: ManagedWslTargetSnapshot = {
      ...initialView,
      version: "1.339.0",
      missingTools: [],
    };

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedWsl: makeStubWslPort({
        list: () => {
          listCalls += 1;
          if (listCalls === 1) return Promise.resolve([initialView]);
          return new Promise((resolve) => {
            resolveBackgroundList = resolve;
          });
        },
      }),
      emitWake: () => {},
      emitManagedDetailsChanged: (ev) => events.push(ev),
    });

    try {
      await lifecycle.syncManagedWsl();
      const targetId = registry.findByManagedKey("wsl-cache")!.id;
      events.length = 0;

      // getDetails resolves immediately with cached details while background list() is still pending.
      const cached = await lifecycle.getDetails(targetId);
      expect(cached).toMatchObject({
        target: targetId,
        version: "1.338.0",
        missingTools: ["make", "g++"],
      });
      expect(listCalls).toBe(2);
      expect(events).toHaveLength(0);

      // Completing the background refresh emits updated details with a higher revision.
      resolveBackgroundList([refreshedView]);
      await vi.waitFor(() => expect(events).toHaveLength(1));
      expect(events[0]!.details).toMatchObject({
        target: targetId,
        version: "1.339.0",
        missingTools: [],
      });
      expect(events[0]!.details!.revision).toBeGreaterThan(cached!.revision);
    } finally {
      lifecycle.dispose();
    }
  });

  it("computes unmanage values (null, stop-first, allowed) and keeps removable aligned", async () => {
    const registry = createConnectionRegistry();
    registry.registerHome({ origin: "http://127.0.0.1:4173", label: "This computer" });

    let wslView: ManagedWslTargetSnapshot = {
      key: "wsl-unm",
      label: "Ubuntu",
      origin: "http://127.0.0.1:5200",
      phase: null,
      phaseStartedAt: null,
      missingTools: null,
      state: { management: "this-desktop", lifecycle: "running", identityProven: true },
    };

    const lifecycle = createManagedLifecycleBridge({
      registry,
      managedHome: {
        state: async () => ({ management: "this-desktop", lifecycle: "running", identityProven: true }),
        run: async () => "http://127.0.0.1:4173",
      },
      managedWsl: makeStubWslPort({
        list: async () => [wslView],
      }),
      emitWake: () => {},
    });

    try {
      // 1. Home console -> unmanage: null, removable: false
      const home = await lifecycle.getDetails(HOME_CONNECTION_ID);
      expect(home?.unmanage).toBeNull();
      expect(home?.removable).toBe(false);

      // 2. Running this-desktop WSL -> unmanage: "stop-first", removable: false
      await lifecycle.syncManagedWsl();
      const targetId = registry.findByManagedKey("wsl-unm")!.id;
      expect(lifecycle.cachedDetails(targetId)).toMatchObject({ unmanage: "stop-first", removable: false });

      // 3. Transitioning phase (restarting) -> unmanage: "stop-first", removable: false
      wslView = {
        ...wslView,
        origin: null,
        phase: "restarting",
        phaseStartedAt: 2000,
        state: { management: "this-desktop", lifecycle: "starting", identityProven: false },
      };
      await lifecycle.syncManagedWsl();
      expect(lifecycle.cachedDetails(targetId)).toMatchObject({ unmanage: "stop-first", removable: false });

      // 4. Stopped this-desktop WSL -> unmanage: "allowed", removable: true
      wslView = {
        ...wslView,
        phase: null,
        phaseStartedAt: null,
        state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
      };
      await lifecycle.syncManagedWsl();
      expect(lifecycle.cachedDetails(targetId)).toMatchObject({ unmanage: "allowed", removable: true });

      // 5. Failed this-desktop WSL -> unmanage: "allowed", removable: true
      wslView = {
        ...wslView,
        state: { management: "this-desktop", lifecycle: "failed", identityProven: false },
        detail: { failure: "build-tools" },
      };
      await lifecycle.syncManagedWsl();
      expect(lifecycle.cachedDetails(targetId)).toMatchObject({ unmanage: "allowed", removable: true });

      // 6. CLI-managed running WSL (not busy) -> unmanage: "allowed", removable: true
      wslView = {
        ...wslView,
        origin: "http://127.0.0.1:5200",
        state: { management: "cli", lifecycle: "running", identityProven: true },
        detail: { takeover: true },
      };
      await lifecycle.syncManagedWsl();
      expect(lifecycle.cachedDetails(targetId)).toMatchObject({ unmanage: "allowed", removable: true });
    } finally {
      lifecycle.dispose();
    }
  });
});
