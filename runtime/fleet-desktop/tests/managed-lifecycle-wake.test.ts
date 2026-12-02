import { describe, expect, it, vi } from "vitest";

import { HOME_CONNECTION_ID, createConnectionRegistry } from "../src/connection-registry.js";
import {
  createManagedLifecycleBridge,
  type ManagedProofState,
  type ManagedWakeEvent,
  type ManagedWslTargetSnapshot,
  type PowerMonitorLike,
} from "../src/managed-lifecycle-bridge.js";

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
      managedWsl: {
        list: async () => [],
        run: wslRun,
      },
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
      managedWsl: {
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
      },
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
});
