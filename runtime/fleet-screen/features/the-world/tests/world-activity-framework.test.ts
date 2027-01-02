// @vitest-environment jsdom
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Group, PerspectiveCamera, Scene, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";

import { createSkyAndLighting } from "../client/engine/sky-and-lighting.js";

import {
  createActivityStorageReader,
  formatActivityInteractPrompt,
  isRestingWorldMonggle,
  type WorldActivityActionContext,
  type WorldActivityDefinition,
  type WorldActivityStorage,
  type WorldMonggleLease,
  type WorldRideHandle,
  type WorldSeatSpec,
} from "../client/activities/activity-contract.js";
import { WorldActivityHost } from "../client/activities/activity-host.js";
import { createWorldActivityRuntime } from "../client/activities/activity-runtime.js";
import type { ChoreographyDirector, LiveActorMotion } from "../client/engine/choreography-director.js";
import { createPlayerAndCameraController } from "../client/engine/player-controller.js";
import type { WorldAssetRegistry } from "../client/engine/world-asset-registry.js";
import { resolveActiveInteractTarget, useWorldShortcuts } from "../client/surfaces/use-world-shortcuts.js";
import {
  beginWorldEntryReveal,
  enterTheWorld,
  getWorldStoreSnapshot,
  mutateWorldActivityState,
  resetWorldProgressData,
  setSittingAtCampfire,
} from "../client/world-store.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { WORLD_ADMIRAL_ACTOR_ID, type WorldActorSpec } from "../shared/world-types.js";

// 월드 스토어가 실제로 구독한 「the-world」 채널을 붙잡아 시험이 서버 사건을 흘려보낸다.
const sse = vi.hoisted(() => ({ listeners: new Map<unknown, Set<(payload: unknown) => void>>() }));
vi.mock("../../../core/client/src/integration/objective-records-sse.js", async (original) => {
  const actual = await original<typeof import("../../../core/client/src/integration/objective-records-sse.js")>();
  return {
    ...actual,
    subscribeServerConsoleChannel: (server: ServerStore, channel: string, listener: (payload: unknown) => void) => {
      if (channel !== "the-world") return () => undefined;
      const held = sse.listeners.get(server) ?? new Set();
      sse.listeners.set(server, held.add(listener));
      return () => { held.delete(listener); };
    },
  };
});

function makeActorSpec(overrides: Partial<WorldActorSpec>): WorldActorSpec {
  return {
    id: "commodore:c1",
    role: "commodore",
    name: "Alpha",
    subtitle: "",
    zoneId: "plaza",
    homeX: 0,
    homeZ: 0,
    state: "idle",
    activity: null,
    workStep: null,
    isRetrying: false,
    workTicker: null,
    needsAttention: false,
    askCount: 0,
    tone: "cerulean",
    baseId: 0,
    shape: "tteok",
    quaker: null,
    hat: null,
    summaryLines: [],
    ...overrides,
  };
}

describe("world activity framework contracts", () => {
  it("preserves existing E priority while allowing region activity spots over passing actors", () => {
    // Existing plaza facility wins over activity spot.
    expect(
      resolveActiveInteractTarget({
        nearMailbox: true,
        nearParadeBell: false,
        nearCampfire: false,
        nearPond: false,
        nearActivity: true,
        activityPriority: "facility",
        nearActor: true,
        nearFishingWater: false,
        mailboxDist: 1.5,
        paradeBellDist: 99,
        campfireDist: 99,
        pondEdgeDist: 99,
        activityDist: 0.8,
        actorDist: 1.0,
        brookEdgeDist: 99,
      }),
    ).toBe("mailbox");

    // Region activity spot (facility priority) wins over passing actor when outside plaza facilities.
    expect(
      resolveActiveInteractTarget({
        nearMailbox: false,
        nearParadeBell: false,
        nearCampfire: false,
        nearPond: false,
        nearActivity: true,
        activityPriority: "facility",
        nearActor: true,
        nearFishingWater: false,
        mailboxDist: 99,
        paradeBellDist: 99,
        campfireDist: 99,
        pondEdgeDist: 99,
        activityDist: 2.2,
        actorDist: 1.0,
        brookEdgeDist: 99,
      }),
    ).toBe("activity");

    // Ambient activity spot yields to nearby actor and fishing.
    expect(
      resolveActiveInteractTarget({
        nearMailbox: false,
        nearParadeBell: false,
        nearCampfire: false,
        nearPond: false,
        nearActivity: true,
        activityPriority: "ambient",
        nearActor: true,
        nearFishingWater: false,
        mailboxDist: 99,
        paradeBellDist: 99,
        campfireDist: 99,
        pondEdgeDist: 99,
        activityDist: 0.5,
        actorDist: 2.0,
        brookEdgeDist: 99,
      }),
    ).toBe("actor");
  });

  it("restores safe walkable exit coordinates when leaving a water seat or ride via setSeat(null), suspend, or exit", () => {
    const ctrl = createPlayerAndCameraController();
    const camera = new PerspectiveCamera(44, 16 / 9, 0.1, 500);
    // Water zone is x >= 10 (not walkable).
    const isWalkable = (x: number, _z: number) => x < 10;
    const getGroundHeight = () => 0.4;
    const resolveMovement = (_cx: number, _cz: number, nx: number, nz: number) => ({ x: nx, z: nz });

    // Start on dry land (x = 4, z = 6).
    ctrl.teleportTo(4, 6, getGroundHeight, resolveMovement, { snapCamera: true });
    expect(isWalkable(ctrl.player.x, ctrl.player.z)).toBe(true);
    const startX = ctrl.player.x;
    const startZ = ctrl.player.z;

    // 1) Onsen seat inside water (x = 18) with walkable explicit exitX/exitZ (x = 7, z = 9).
    const seatWithExit: WorldSeatSpec = {
      id: "onsen:pool",
      kind: "onsen",
      x: 18,
      z: 12,
      faceX: 18,
      faceZ: 8,
      exitX: 7,
      exitZ: 9,
      pose: "soak",
    };
    ctrl.setSeat(seatWithExit, { isWalkable, getGroundHeight });
    expect(ctrl.player.x).toBe(18);
    ctrl.setSeat(null, { isWalkable, getGroundHeight });
    expect(ctrl.player.x).toBe(7);
    expect(ctrl.player.z).toBe(9);
    expect(isWalkable(ctrl.player.x, ctrl.player.z)).toBe(true);

    // 2) Seat inside water whose exitX/exitZ is ALSO non-walkable -> falls back to pre-sit walkable spot.
    ctrl.teleportTo(startX, startZ, getGroundHeight, resolveMovement, { snapCamera: true });
    const preX = ctrl.player.x;
    const preZ = ctrl.player.z;
    ctrl.setSeat(
      { ...seatWithExit, exitX: 22, exitZ: 15 },
      { isWalkable, getGroundHeight },
    );
    expect(ctrl.player.x).toBe(18);
    ctrl.setSuspended(true);
    expect(ctrl.getActiveSeat()).toBeNull();
    expect(ctrl.player.x).toBeCloseTo(preX, 4);
    expect(ctrl.player.z).toBeCloseTo(preZ, 4);
    ctrl.setSuspended(false);

    // 3) Seat without exitX/exitZ released by lifecycle escaping -> returns to pre-sit walkable spot.
    ctrl.setSeat(
      { id: "onsen:no-exit", kind: "onsen", x: 19, z: 10, faceX: 19, faceZ: 6 },
      { isWalkable, getGroundHeight },
    );
    expect(ctrl.player.x).toBe(19);
    ctrl.update({
      dt: 0.016,
      lifecycle: "escaping",
      cameraMode: "follow",
      reducedMotion: true,
      inputLocked: false,
      focusActorPos: null,
      camera,
      getGroundHeight,
      resolveMovement,
      isWalkable,
      onDustParticle: () => {},
    });
    expect(ctrl.getActiveSeat()).toBeNull();
    expect(isWalkable(ctrl.player.x, ctrl.player.z)).toBe(true);

    // 4) Boat ride on water: dismount via lifecycle suspend falls back to pre-ride walkable spot if onDismount is in water.
    const boatRide: WorldRideHandle = {
      id: "wetland:boat",
      step: () => ({ x: 25, y: -0.05, seatHeight: 0.25, z: 14, yaw: 0, speed: 3 }),
      onDismount: () => ({ x: 24, z: 14 }), // blocked water -> must fall back to pre-ride walkable spot
    };
    ctrl.startRide(boatRide, { isWalkable, getGroundHeight });
    ctrl.update({
      dt: 0.016,
      lifecycle: "open",
      cameraMode: "follow",
      reducedMotion: true,
      inputLocked: false,
      focusActorPos: null,
      camera,
      getGroundHeight,
      resolveMovement,
      isWalkable,
      onDustParticle: () => {},
    });
    expect(ctrl.player.x).toBe(25);
    expect(ctrl.player.y).toBeCloseTo(0.2, 4);
    ctrl.setSuspended(true);
    expect(ctrl.getActiveRide()).toBeNull();
    expect(isWalkable(ctrl.player.x, ctrl.player.z)).toBe(true);

    ctrl.dispose();
  });

  it("selects only resting monggles, enforces exclusive leases, auto-revokes on duty, and restores labels/companions", () => {
    expect(isRestingWorldMonggle(makeActorSpec({ state: "idle" }))).toBe(true);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "fresh" }))).toBe(true);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "done" }))).toBe(true);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "ended" }))).toBe(true);
    expect(isRestingWorldMonggle(makeActorSpec({ id: WORLD_ADMIRAL_ACTOR_ID, state: "idle" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "running" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "awaiting" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "decision" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "review" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "error" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "unseen" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "idle", needsAttention: true }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "idle", isRetrying: true }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "idle", activity: "background" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "idle", workStep: "edit" }))).toBe(false);
    expect(isRestingWorldMonggle(makeActorSpec({ state: "idle", askCount: 1 }))).toBe(false);

    const restingSpec = makeActorSpec({ id: "commodore:rest", name: "Rest", state: "idle" });
    const companionSpec = makeActorSpec({ id: "commodore:comp", name: "Comp", state: "idle" });
    const workingSpec = makeActorSpec({ id: "commodore:work", name: "Work", state: "running", activity: "edit" });

    const motions = new Map<string, LiveActorMotion>([
      [restingSpec.id, { spec: restingSpec, x: 20, z: 20, tx: 20, tz: 20 } as LiveActorMotion],
      [companionSpec.id, { spec: companionSpec, x: 5, z: 5, tx: 5, tz: 5 } as LiveActorMotion],
      [workingSpec.id, { spec: workingSpec, x: 10, z: 10, tx: 10, tz: 10 } as LiveActorMotion],
    ]);
    const hiddenLabels = new Set<string>();
    const companions = [companionSpec.id];
    const leaseTargets = new Map<string, unknown>();

    const mockDirector = {
      motions,
      getCompanionActorIds: () => companions,
      setActivityLeaseTarget: (id: string, target: unknown) => {
        if (target) leaseTargets.set(id, target);
        else leaseTargets.delete(id);
      },
      placeActivityActor: (id: string, x: number, z: number) => {
        const m = motions.get(id);
        if (!m) return false;
        m.x = x;
        m.z = z;
        return true;
      },
      playActivityActorEmote: vi.fn(() => true),
      setActivityActorSpeech: vi.fn(() => true),
      setActorLabelHidden: (id: string, hidden: boolean) => {
        if (hidden) hiddenLabels.add(id);
        else hiddenLabels.delete(id);
      },
      isActorLabelHidden: (id: string) => hiddenLabels.has(id),
      spawnBurst: () => {},
      spawnTrailSparkle: () => {},
    } as unknown as ChoreographyDirector;

    const revoked: { id: string; reason: string }[] = [];
    let leaseA: WorldMonggleLease | null = null;
    let leaseB: WorldMonggleLease | null = null;
    let compLease: WorldMonggleLease | null = null;

    const actA: WorldActivityDefinition = {
      id: "act-a",
      onInteract: () => {},
      createStage(ctx) {
        // Working monggle cannot be borrowed.
        expect(ctx.borrowMonggle(workingSpec.id)).toBeNull();
        // Companion excluded by default.
        expect(ctx.borrowMonggle(companionSpec.id)).toBeNull();
        // Companion allowed when explicitly requested.
        compLease = ctx.borrowMonggle(companionSpec.id, { includeCompanions: true });
        expect(compLease).not.toBeNull();
        compLease?.release();
        expect(companions).toContain(companionSpec.id);

        leaseA = ctx.borrowMonggle(restingSpec.id, {
          onRevoked: (id, reason) => {
            revoked.push({ id, reason });
            if (reason === "duty") leaseA?.speak("Duty calls!", 3.5);
          },
        });
        expect(leaseA).not.toBeNull();
        // placeAt rejects spots too close to player (<6m) or unwalkable.
        expect(leaseA!.placeAt(1, 1)).toBe(false);
        expect(leaseA!.placeAt(15, 15)).toBe(true);
        leaseA!.setLabelHidden(true);
        expect(hiddenLabels.has(restingSpec.id)).toBe(true);
        return { root: new Group() };
      },
    };
    const actB: WorldActivityDefinition = {
      id: "act-b",
      onInteract: () => {},
      createStage(ctx) {
        // Exclusive lease: act-b cannot borrow the same monggle while act-a holds it.
        leaseB = ctx.borrowMonggle(restingSpec.id);
        expect(leaseB).toBeNull();
        return { root: new Group() };
      },
    };

    const dummyStorage: WorldActivityStorage = {
      items: {},
      records: {},
      notes: {},
      getItemCount: () => 0,
      getRecord: () => 0,
      getNote: () => null,
      mutate: async () => ({ applied: true }),
    };

    const runtime = createWorldActivityRuntime([actA, actB], {
      parent: new Group(),
      assets: {} as WorldAssetRegistry,
      director: mockDirector,
      getGroundHeight: () => 0.4,
      getWaterLevel: () => null,
      isWalkable: (x) => x < 50,
      resolveMovement: (_cx, _cz, nx, nz) => ({ x: nx, z: nz }),
      isReducedMotion: () => false,
      getPlayerPosition: () => ({ x: 0, z: 0 }),
      getBusyActorIds: () => new Set(),
      getStorage: () => dummyStorage,
      getLocale: () => "ko",
      pushToast: () => {},
      triggerPlayerEmote: () => {},
      setSeat: () => {},
      getActiveSeat: () => null,
      startRide: () => true,
      stopRide: () => {},
      getActiveRideId: () => null,
      setCameraOverride: () => {},
      playSfx: () => {},
    });

    // When the leased monggle starts working, the framework auto-revokes, allows a duty farewell line, and restores the hidden label.
    motions.get(restingSpec.id)!.spec = makeActorSpec({ id: restingSpec.id, state: "running", activity: "run" });
    runtime.reconcileLeases();
    expect((leaseA as WorldMonggleLease | null)?.active).toBe(false);
    expect(hiddenLabels.has(restingSpec.id)).toBe(false);
    expect(revoked).toEqual([{ id: restingSpec.id, reason: "duty" }]);
    expect(mockDirector.setActivityActorSpeech).toHaveBeenCalledWith(restingSpec.id, "Duty calls!", 3.5);

    // Releasing all leases on World leave/suspend restores labels and clears active leases.
    motions.get(restingSpec.id)!.spec = makeActorSpec({ id: restingSpec.id, state: "idle" });
    const leaveLeases: WorldMonggleLease[] = [];
    const leaveAct: WorldActivityDefinition = {
      id: "act-leave",
      onInteract: () => {},
      createStage(ctx) {
        const l = ctx.borrowMonggle(restingSpec.id);
        if (l) {
          l.setLabelHidden(true);
          leaveLeases.push(l);
        }
        return { root: new Group() };
      },
    };
    const leaveRuntime = createWorldActivityRuntime([leaveAct], {
      parent: new Group(),
      assets: {} as WorldAssetRegistry,
      director: mockDirector,
      getGroundHeight: () => 0.4,
      getWaterLevel: () => null,
      isWalkable: (x) => x < 50,
      resolveMovement: (_cx, _cz, nx, nz) => ({ x: nx, z: nz }),
      isReducedMotion: () => false,
      getPlayerPosition: () => ({ x: 0, z: 0 }),
      getBusyActorIds: () => new Set(),
      getStorage: () => dummyStorage,
      getLocale: () => "ko",
      pushToast: () => {},
      triggerPlayerEmote: () => {},
      setSeat: () => {},
      getActiveSeat: () => null,
      startRide: () => true,
      stopRide: () => {},
      getActiveRideId: () => null,
      setCameraOverride: () => {},
      playSfx: () => {},
    });
    expect(leaveLeases[0]?.active).toBe(true);
    expect(hiddenLabels.has(restingSpec.id)).toBe(true);
    leaveRuntime.releaseAllLeases();
    expect(leaveLeases[0]?.active).toBe(false);
    expect(hiddenLabels.has(restingSpec.id)).toBe(false);
    leaveRuntime.dispose();

    runtime.dispose();
  });

  it("handles old hosts without new fields and avoids optimistic pickups or retries when activityMutation returns 400", async () => {
    const retained = new Map<string, unknown>();
    const kv = new Map<string, string>();
    const calls: { method: string; path: string }[] = [];
    const oldHostResponse = {
      state: {
        version: 1,
        weatherMode: "sakura",
        auroraEnabled: true,
        unlockedStamps: ["first_dive"],
        caughtFishCounts: {},
        releasedFishIds: [],
        operationFlag: null,
        pinnedDestinations: [],
        mailboxReadKeys: [],
        focusDailySessions: null,
        // Intentionally omitting activityItems, activityRecords, activityNotes (old host)
        updatedAt: 1_700_000_000_000,
      },
      persisted: true,
      persistedFields: ["weatherMode", "unlockedStamps"],
      updatedAt: 1_700_000_000_000,
    };

    const fakeServer = {
      id: "old-host-test",
      kind: "home",
      connection: { kind: "home" },
      storage: {
        get: (k: string) => kv.get(k) ?? null,
        set: (k: string, v: string | null) => {
          if (v === null) kv.delete(k);
          else kv.set(k, v);
        },
      },
      sessionStorage: {
        get: () => null,
        set: () => {},
      },
      isOpen: () => true,
      isReadOnly: () => false,
      request: async (pathname: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        calls.push({ method, path: pathname });
        if (method === "GET") {
          return new Response(JSON.stringify(oldHostResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        // Old host rejects unknown activityMutation with 400.
        return new Response(JSON.stringify({ error: "invalid_request" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      },
      retain<T>(key: string, create: () => T): T {
        if (!retained.has(key)) retained.set(key, create());
        return retained.get(key) as T;
      },
      getRetained<T>(key: string): T | undefined {
        return retained.get(key) as T | undefined;
      },
    } as unknown as ServerStore;

    // Wait for initial bucket load GET if any, then assert exact single POST + reconcile GET on 400.
    getWorldStoreSnapshot(fakeServer);
    await new Promise((r) => setTimeout(r, 10));
    calls.length = 0;

    // Old host rejects activityMutation with 400 -> no optimistic pickup, single POST (no auto-retry),
    // triggers reconcile GET that omits activityItems/activityRecords/activityNotes and loads cleanly.
    const res = await mutateWorldActivityState(
      { itemDeltas: [{ id: "mushroom:glow_cap", delta: 1 }] },
      fakeServer,
    );
    expect(res).toEqual({ applied: false, reason: "unsupported_host" });
    await new Promise((r) => setTimeout(r, 10));
    const postCount = calls.filter((c) => c.method === "POST").length;
    const getCount = calls.filter((c) => c.method === "GET").length;
    expect(postCount).toBe(1);
    expect(getCount).toBe(1);
    const snapAfter = getWorldStoreSnapshot(fakeServer);
    expect(snapAfter.weatherMode).toBe("sakura");
    expect(snapAfter.activityItems).toEqual({});
    expect(snapAfter.activityRecords).toEqual({});
    expect(snapAfter.activityNotes).toEqual({});
  });

  it("ignores stale older-updatedAt reads for activity fields and prevents pre-reset late responses from resurrecting cleared state", async () => {
    const kv = new Map<string, string>();
    const retained = new Map<string, unknown>();
    const postBodies: Record<string, unknown>[] = [];
    let releaseSlowGet: (() => void) | null = null;
    let releaseSlowPreResetMutate: (() => void) | null = null;
    let getCallCount = 0;

    const makeStateResponse = (
      updatedAt: number,
      overrides: {
        activityItems?: Record<string, number>;
        activityRecords?: Record<string, number>;
        activityNotes?: Record<string, string>;
        activityMutationResult?: { applied: true };
      } = {},
    ) => ({
      state: {
        version: 1,
        weatherMode: "clear",
        auroraEnabled: true,
        unlockedStamps: [],
        caughtFishCounts: {},
        releasedFishIds: [],
        operationFlag: null,
        pinnedDestinations: [],
        mailboxReadKeys: [],
        focusDailySessions: null,
        wardrobe: { owned: [], outfits: {} },
        activityItems: overrides.activityItems ?? {},
        activityRecords: overrides.activityRecords ?? {},
        activityNotes: overrides.activityNotes ?? {},
        updatedAt,
      },
      persisted: true,
      persistedFields: ["weatherMode", "activityItems", "activityRecords", "activityNotes"],
      updatedAt,
      ...(overrides.activityMutationResult ? { activityMutationResult: overrides.activityMutationResult } : {}),
    });

    const fakeServer = {
      key: "test-server-stale-reset",
      connection: { kind: "home" },
      storage: {
        get: (k: string) => kv.get(k) ?? null,
        set: (k: string, v: string | null) => {
          if (v === null) kv.delete(k);
          else kv.set(k, v);
        },
      },
      sessionStorage: { get: () => null, set: () => {} },
      isOpen: () => true,
      isReadOnly: () => false,
      request: async (_pathname: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "GET") {
          getCallCount += 1;
          // Hold initial GET (updatedAt 1000) until after a pickup completes at updatedAt 2000.
          if (getCallCount === 1) {
            await new Promise<void>((resolve) => {
              releaseSlowGet = resolve;
            });
          }
          return new Response(JSON.stringify(makeStateResponse(1000)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        postBodies.push(body);
        // The previous host supports wardrobe storage but rejects the new reset flag.
        if (body.clearWardrobe) return new Response(null, { status: 400 });
        if (body.clearActivityState === true) {
          return new Response(JSON.stringify(makeStateResponse(3000)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (body.activityMutation) {
          const mut = body.activityMutation as { itemDeltas?: Array<{ id: string }> };
          const id = mut.itemDeltas?.[0]?.id ?? "";
          if (id === "shell:late_pre_reset") {
            await new Promise<void>((resolve) => {
              releaseSlowPreResetMutate = resolve;
            });
            return new Response(
              JSON.stringify(
                makeStateResponse(2500, {
                  activityItems: { "shell:a": 1, "shell:late_pre_reset": 1 },
                  activityMutationResult: { applied: true },
                }),
              ),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify(
              makeStateResponse(2000, {
                activityItems: { "shell:a": 1 },
                activityRecords: { "visit:forest-gate": 1 },
                activityNotes: { "constellation:1": "star" },
                activityMutationResult: { applied: true },
              }),
            ),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify(makeStateResponse(2900)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      retain<T>(key: string, create: () => T): T {
        if (!retained.has(key)) retained.set(key, create());
        return retained.get(key) as T;
      },
      getRetained<T>(key: string): T | undefined {
        return retained.get(key) as T | undefined;
      },
    } as unknown as ServerStore;

    // 1. Trigger initial GET (held at updatedAt 1000), then pick up shell:a at updatedAt 2000.
    getWorldStoreSnapshot(fakeServer);
    const pickupRes = await mutateWorldActivityState(
      { itemDeltas: [{ id: "shell:a", delta: 1 }] },
      fakeServer,
    );
    expect(pickupRes).toEqual({ applied: true });
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({ "shell:a": 1 });

    // Release stale GET (updatedAt 1000 < 2000): picked-up item must NOT disappear.
    (releaseSlowGet as (() => void) | null)?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({ "shell:a": 1 });
    expect(getWorldStoreSnapshot(fakeServer).activityRecords).toEqual({ "visit:forest-gate": 1 });
    expect(getWorldStoreSnapshot(fakeServer).activityNotes).toEqual({ "constellation:1": "star" });

    // 2. Start a pre-reset mutate, then call resetWorldProgressData before it resolves.
    // The clear request serializes behind the pending mutate so the server always processes reset last.
    const lateMutatePromise = mutateWorldActivityState(
      { itemDeltas: [{ id: "shell:late_pre_reset", delta: 1 }] },
      fakeServer,
    );
    await new Promise((r) => setTimeout(r, 5));
    resetWorldProgressData(fakeServer);
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({});
    expect(getWorldStoreSnapshot(fakeServer).activityRecords).toEqual({});
    expect(getWorldStoreSnapshot(fakeServer).activityNotes).toEqual({});

    // Clear must wait for the in-flight mutate before sending, and the late mutate must not resurrect local state.
    expect(postBodies.some((b) => b.clearActivityState === true)).toBe(false);
    (releaseSlowPreResetMutate as (() => void) | null)?.();
    await lateMutatePromise;
    await new Promise((r) => setTimeout(r, 15));
    expect(postBodies.filter(b => b.clearActivityState)).toEqual([
      { clearActivityState: true, clearWardrobe: true },
      { clearActivityState: true },
    ]);
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({});
    expect(getWorldStoreSnapshot(fakeServer).activityRecords).toEqual({});
    expect(getWorldStoreSnapshot(fakeServer).activityNotes).toEqual({});
  });

  it("reconciles clear failure via GET and handles cross-console SSE clears while idle or mid-pickup", async () => {
    const kv = new Map<string, string>();
    const retained = new Map<string, unknown>();
    let serverItems: Record<string, number> = { "shell:a": 1 };
    let serverUpdatedAt = 1000;
    let failNextClear = true;
    let releasePickup: (() => void) | null = null;
    let pickupReturnsUpdatedAt = 3000;
    let pickupReturnsItems: Record<string, number> = { "shell:b": 1 };

    const makeStateResponse = (
      updatedAt: number,
      items: Record<string, number>,
      extra: Record<string, unknown> = {},
    ) => ({
      state: {
        version: 1,
        weatherMode: "clear",
        auroraEnabled: true,
        unlockedStamps: [],
        caughtFishCounts: {},
        releasedFishIds: [],
        operationFlag: null,
        pinnedDestinations: [],
        mailboxReadKeys: [],
        focusDailySessions: null,
        activityItems: items,
        activityRecords: {},
        activityNotes: {},
        updatedAt,
      },
      persisted: true,
      persistedFields: ["weatherMode", "activityItems", "activityRecords", "activityNotes"],
      updatedAt,
      ...extra,
    });

    const emitWorldSse = (updatedAt: number, items: Record<string, number>) => {
      const payload = { op: "state", ...makeStateResponse(updatedAt, items) };
      for (const fn of sse.listeners.get(fakeServer) ?? []) fn(payload);
    };

    const fakeServer = {
      key: "test-server-sse-clear",
      connection: { kind: "home" },
      storage: {
        get: (k: string) => kv.get(k) ?? null,
        set: (k: string, v: string | null) => {
          if (v === null) kv.delete(k);
          else kv.set(k, v);
        },
      },
      sessionStorage: { get: () => null, set: () => {} },
      isOpen: () => true,
      isReadOnly: () => false,
      request: async (_pathname: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method === "GET") {
          return new Response(JSON.stringify(makeStateResponse(serverUpdatedAt, serverItems)), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (body.clearActivityState === true && failNextClear) {
          failNextClear = false;
          return new Response(JSON.stringify({ error: "temporary_error" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (body.activityMutation) {
          await new Promise<void>((resolve) => {
            releasePickup = resolve;
          });
          return new Response(
            JSON.stringify(
              makeStateResponse(pickupReturnsUpdatedAt, pickupReturnsItems, {
                activityMutationResult: { applied: true },
              }),
            ),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify(makeStateResponse(serverUpdatedAt, serverItems)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      retain<T>(key: string, create: () => T): T {
        if (!retained.has(key)) retained.set(key, create());
        return retained.get(key) as T;
      },
      getRetained<T>(key: string): T | undefined {
        return retained.get(key) as T | undefined;
      },
    } as unknown as ServerStore;

    // 1. Initial load sees shell:a. Clear fails (503) -> reconcile GET restores shell:a so it never silently resurrects later.
    getWorldStoreSnapshot(fakeServer);
    await new Promise((r) => setTimeout(r, 10));
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({ "shell:a": 1 });

    resetWorldProgressData(fakeServer);
    await new Promise((r) => setTimeout(r, 15));
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({ "shell:a": 1 });

    // 2. Another console clears activity state via SSE (updatedAt 2000) -> cleared here immediately.
    serverItems = {};
    serverUpdatedAt = 2000;
    emitWorldSse(2000, {});
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({});

    // 3. Mid-pickup SSE clear with NEWER updatedAt (3500 > pickup's 3000) defers until pickup resolves, then clears.
    pickupReturnsUpdatedAt = 3000;
    pickupReturnsItems = { "shell:b": 1 };
    const p1 = mutateWorldActivityState({ itemDeltas: [{ id: "shell:b", delta: 1 }] }, fakeServer);
    await new Promise((r) => setTimeout(r, 5));
    emitWorldSse(3500, {});
    (releasePickup as (() => void) | null)?.();
    await p1;
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({});

    // 4. Mid-pickup SSE clear with OLDER updatedAt (3600 < pickup's 4000) defers and is skipped when pickup resolves.
    pickupReturnsUpdatedAt = 4000;
    pickupReturnsItems = { "shell:c": 1 };
    const p2 = mutateWorldActivityState({ itemDeltas: [{ id: "shell:c", delta: 1 }] }, fakeServer);
    await new Promise((r) => setTimeout(r, 5));
    emitWorldSse(3600, {});
    (releasePickup as (() => void) | null)?.();
    await p2;
    expect(getWorldStoreSnapshot(fakeServer).activityItems).toEqual({ "shell:c": 1 });
  });

  it("updates open overlay immediately when storage changes after mutate without closing the overlay", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const activity: WorldActivityDefinition = {
      id: "craft-demo",
      onInteract: () => {},
      Overlay: ({ ctx }) => {
        const count = ctx.storage.getItemCount("snack:skewer");
        return createElement(
          "div",
          { "data-testid": "overlay-count" },
          createElement("span", null, String(count)),
          createElement(
            "button",
            {
              type: "button",
              "data-testid": "craft-btn",
              onClick: () => {
                void ctx.storage.mutate({ itemDeltas: [{ id: "snack:skewer", delta: 1 }] });
              },
            },
            "craft",
          ),
        );
      },
    };

    let items: Record<string, number> = { "snack:skewer": 1 };
    const buildCtx = (): WorldActivityActionContext => {
      const storage: WorldActivityStorage = {
        ...createActivityStorageReader(items, {}, {}),
        mutate: async (mutation) => {
          for (const d of mutation.itemDeltas ?? []) {
            items = { ...items, [d.id]: (items[d.id] ?? 0) + d.delta };
          }
          renderHost();
          return { applied: true };
        },
      };
      return {
        playerX: 0,
        playerZ: 0,
        currentRegionId: null,
        timeMode: "day",
        nightFactor: 0,
        weatherMode: "clear",
        previousWeatherMode: null,
        weatherChangedAt: 0,
        season: "winter",
        rainbowActive: false,
        companionActorIds: [],
        restingMonggleCount: 0,
        locale: "ko",
        storage,
        activeSeat: null,
        activeRideId: null,
        activeCameraOverrideId: null,
        restingMonggles: [],
        activeAmbientSoundId: null,
        unlockedAmbientSounds: [],
        openOverlay: () => {},
        closeOverlay: () => {},
        setSeat: () => {},
        startRide: () => false,
        stopRide: () => {},
        setCameraOverride: () => {},
        setAmbientSound: () => {},
        sendEngineCommand: () => {},
        challenge: { tier: null, open() {}, progress() {}, finish() {}, cancel() {} },
        playSfx: () => {},
        pushToast: () => {},
      };
    };

    const renderHost = () => {
      act(() => {
        root.render(
          createElement(WorldActivityHost, {
            locale: "ko",
            suppressed: false,
            activeSession: { activityId: "craft-demo", spotId: "campfire" },
            activeActivity: activity,
            actionCtx: buildCtx(),
            activeSeat: null,
            seatActions: [],
            activeRideId: null,
            rideBannerText: null,
            onStandUpSeat: () => {},
            onStopRide: () => {},
            onCloseOverlay: () => {},
            onTriggerSeatAction: () => {},
          }),
        );
      });
    };

    renderHost();
    expect(container.querySelector('[data-testid="overlay-count"] span')?.textContent).toBe("1");
    await act(async () => {
      (container.querySelector('[data-testid="craft-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="overlay-count"] span')?.textContent).toBe("2");

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("tracks rain-to-clear auto rainbow state and suppresses only auto distant rainbow until activity disposes", () => {
    const scene = new Scene();
    const sky = createSkyAndLighting(scene);
    const origin = new Vector3(0, 0, 0);

    // Rain -> Clear activates automatic rainbow.
    sky.setWeather("rain");
    expect(sky.isRainbowActive()).toBe(false);
    sky.setWeather("clear");
    expect(sky.isRainbowActive()).toBe(true);
    sky.update(2.0, 2.0, "day", origin, []);
    const rainbowMesh = scene.getObjectByName("world-sky-rainbow");
    expect(rainbowMesh?.visible).toBe(true);

    // Activity suppressing distant sky rainbow hides auto rainbow mesh while keeping isRainbowActive() true.
    let suppressFn: ((suppressed: boolean) => void) | null = null;
    const suppressedCalls: boolean[] = [];
    const dummyStorage: WorldActivityStorage = {
      items: {},
      records: {},
      notes: {},
      getItemCount: () => 0,
      getRecord: () => 0,
      getNote: () => null,
      mutate: async () => ({ applied: true }),
    };
    const runtime = createWorldActivityRuntime(
      [
        {
          id: "rainbow-end",
          onInteract: () => {},
          createStage(ctx) {
            suppressFn = ctx.setSkyRainbowSuppressed;
            return { root: new Group() };
          },
        },
      ],
      {
        parent: new Group(),
        assets: {} as WorldAssetRegistry,
        director: {
          motions: new Map(),
          getCompanionActorIds: () => [],
          setActivityLeaseTarget: () => {},
          setActorLabelHidden: () => {},
          spawnBurst: () => {},
          spawnTrailSparkle: () => {},
        } as unknown as ChoreographyDirector,
        getGroundHeight: () => 0.4,
        getWaterLevel: () => null,
        isWalkable: () => true,
        resolveMovement: (_cx, _cz, nx, nz) => ({ x: nx, z: nz }),
        isReducedMotion: () => false,
        getPlayerPosition: () => ({ x: 0, z: 0 }),
        getBusyActorIds: () => new Set(),
        getStorage: () => dummyStorage,
        getLocale: () => "ko",
        pushToast: () => {},
        triggerPlayerEmote: () => {},
        setSeat: () => {},
        getActiveSeat: () => null,
        startRide: () => true,
        stopRide: () => {},
        getActiveRideId: () => null,
        setCameraOverride: () => {},
        setAutoRainbowSuppressed: (suppressed) => {
          suppressedCalls.push(suppressed);
          sky.setAutoRainbowSuppressed(suppressed);
        },
        playSfx: () => {},
      },
    );

    expect(suppressFn).not.toBeNull();
    (suppressFn as unknown as (suppressed: boolean) => void)(true);
    sky.update(0.5, 2.5, "day", origin, []);
    expect(sky.isRainbowActive()).toBe(true);
    expect(rainbowMesh?.visible).toBe(false);

    // Manual celebration triggerRainbow still shows even while auto rainbow is suppressed.
    sky.triggerRainbow(10);
    sky.update(1.5, 4.0, "day", origin, []);
    expect(rainbowMesh?.visible).toBe(true);

    // Disposing activityRuntime automatically releases sky rainbow suppression.
    runtime.dispose();
    expect(suppressedCalls.at(-1)).toBe(false);
    sky.dispose();
  });

  it("hides seat actions while an activity overlay is open and keeps seated state on Esc", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    vi.useFakeTimers();
    enterTheWorld({ reducedMotion: true });
    beginWorldEntryReveal({ reducedMotion: true });
    vi.advanceTimersByTime(1000);
    expect(getWorldStoreSnapshot().lifecycle).toBe("open");
    setSittingAtCampfire(true);

    const seat: WorldSeatSpec = {
      id: "onsen-bath",
      x: 10,
      z: 20,
      faceX: 10,
      faceZ: 21,
      bannerLabel: { ko: "온천욕 중", en: "Soaking" },
    };
    const seatActions = [
      {
        key: "a:1",
        activityId: "a",
        action: { id: "1", label: { ko: "입욕제 넣기", en: "Add bath salt" }, onTrigger: () => {} },
      },
      {
        key: "a:2",
        activityId: "a",
        action: { id: "2", label: { ko: "물장구", en: "Splash" }, onTrigger: () => {} },
      },
      {
        key: "a:3",
        activityId: "a",
        action: { id: "3", label: { ko: "수건 얹기", en: "Towel" }, onTrigger: () => {} },
      },
    ];
    let sessionOpen = true;
    let stoodUp = 0;

    const DemoOverlay = () =>
      createElement("div", { "data-testid": "demo-overlay" }, createElement("input", { "data-testid": "demo-input" }));

    const activity: WorldActivityDefinition = {
      id: "bath-salts",
      onInteract: () => {},
      Overlay: DemoOverlay,
    };

    const dummyCtx = {
      playerX: 0,
      playerZ: 0,
      currentRegionId: null,
      timeMode: "day" as const,
      nightFactor: 0,
      weatherMode: "clear" as const,
      previousWeatherMode: null,
      weatherChangedAt: 0,
      season: "winter" as const,
      rainbowActive: false,
      companionActorIds: [],
      restingMonggleCount: 0,
      locale: "ko" as const,
      storage: {
        items: {},
        records: {},
        notes: {},
        getItemCount: () => 0,
        getRecord: () => 0,
        getNote: () => null,
        mutate: async () => ({ applied: true as const }),
      },
      activeSeat: seat,
      activeRideId: null,
      activeCameraOverrideId: null,
      restingMonggles: [],
      activeAmbientSoundId: null,
      unlockedAmbientSounds: [],
      openOverlay: () => {},
      closeOverlay: () => {},
      setSeat: () => {},
      startRide: () => false,
      stopRide: () => {},
      setCameraOverride: () => {},
      setAmbientSound: () => {},
      sendEngineCommand: () => {},
      challenge: { tier: null, open() {}, progress() {}, finish() {}, cancel() {} },
      playSfx: () => {},
      pushToast: () => {},
    };

    function Harness({ overlayOpen }: { readonly overlayOpen: boolean }) {
      const rootRef = useRef<HTMLDivElement | null>(null);
      const controlsGuideOpenRef = useRef(false);
      const pondViewOpenRef = useRef(false);
      const activeInteractTargetRef = useRef(null);
      const activityOverlayOpenRef = useRef(overlayOpen);
      activityOverlayOpenRef.current = overlayOpen;
      const activitySeatActiveRef = useRef(true);

      useWorldShortcuts({
        enabled: true,
        rootRef,
        controlsGuideOpenRef,
        pondViewOpenRef,
        activeInteractTargetRef,
        activityOverlayOpenRef,
        activitySeatActiveRef,
        onToggleControlsGuide: () => {},
        onCloseControlsGuide: () => {},
        onTogglePondView: () => {},
        onClosePondView: () => {},
        onToggleDebugPanel: () => {},
        onFocusNextUrgentActor: () => {},
        onOpenMailbox: () => {},
        onRingParadeBell: () => {},
        onCloseActivityOverlay: () => {
          sessionOpen = false;
        },
        onStandUpActivitySeat: () => {
          stoodUp += 1;
        },
        onStartFishing: () => {},
        onReelFishing: () => {},
        onCancelFishing: () => {},
      });

      return createElement(
        "div",
        { ref: rootRef, className: "the-world-root" },
        createElement(WorldActivityHost, {
          locale: "ko",
          suppressed: false,
          activeSession: overlayOpen ? { activityId: "bath-salts", spotId: "onsen" } : null,
          activeActivity: overlayOpen ? activity : null,
          actionCtx: overlayOpen ? dummyCtx : null,
          activeSeat: seat,
          seatActions,
          activeRideId: null,
          rideBannerText: null,
          focusTimer: createElement("div", { className: "the-world-focus-timer is-campfire" }, "timer"),
          onStandUpSeat: () => {},
          onStopRide: () => {},
          onCloseOverlay: () => {
            sessionOpen = false;
          },
          onTriggerSeatAction: () => {},
        }),
      );
    }

    const render = () => {
      act(() => {
        root.render(createElement(Harness, { overlayOpen: sessionOpen }));
      });
    };

    // While overlay is open: extra seat actions are hidden inside seat dock.
    render();
    expect(container.querySelector(".the-world-seat-dock")).not.toBeNull();
    expect(container.querySelector("[data-activity-seat-action]")).toBeNull();

    // Pressing Esc while focused inside an overlay input closes ONLY the overlay and keeps seated state.
    const input = container.querySelector('[data-testid="demo-input"]') as HTMLInputElement;
    input.focus();
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(sessionOpen).toBe(false);
    expect(stoodUp).toBe(0);
    expect(getWorldStoreSnapshot().sittingAtCampfire).toBe(true);

    // Re-rendering after overlay closes restores the 3 seat action buttons next to the way out of the seat.
    render();
    const actionsEl = container.querySelector('[role="toolbar"]') as HTMLElement | null;
    expect(actionsEl).not.toBeNull();
    expect(actionsEl?.querySelectorAll("[data-activity-seat-action]").length).toBe(3);
    expect(container.querySelector(`[data-activity-seat-banner="${seat.id}"]`)).not.toBeNull();

    // Also verify non-input Esc while overlay is open closes ONLY the overlay.
    sessionOpen = true;
    render();
    expect(container.querySelector("[data-activity-seat-action]")).toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(sessionOpen).toBe(false);
    expect(stoodUp).toBe(0);
    expect(getWorldStoreSnapshot().sittingAtCampfire).toBe(true);

    setSittingAtCampfire(false);
    vi.useRealTimers();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("prepends E · prefix to activity proximity prompts once without duplicating existing prefixes", () => {
    expect(
      formatActivityInteractPrompt(
        { ko: "윗탕에 몸 담그기", en: "Soak in the Upper Bath" },
        "ko",
      ),
    ).toBe("E · 윗탕에 몸 담그기");
    expect(
      formatActivityInteractPrompt(
        { ko: "윗탕에 몸 담그기", en: "Soak in the Upper Bath" },
        "en",
      ),
    ).toBe("E · Soak in the Upper Bath");
    expect(
      formatActivityInteractPrompt(
        { ko: "E · 유적의 숲 쉼터에 앉기", en: "E · Rest at Forest Gate" },
        "ko",
      ),
    ).toBe("E · 유적의 숲 쉼터에 앉기");
    expect(
      formatActivityInteractPrompt(
        { ko: "E·나룻배 타기", en: "e · Board Rowboat" },
        "ko",
      ),
    ).toBe("E·나룻배 타기");
    expect(
      formatActivityInteractPrompt(
        { ko: "E·나룻배 타기", en: "e · Board Rowboat" },
        "en",
      ),
    ).toBe("e · Board Rowboat");
  });
});
