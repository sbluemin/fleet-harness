// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class StubWebGLRenderer {
    private readonly canvas: HTMLCanvasElement;
    private pixelRatio = 1;
    toneMapping = 0;
    toneMappingExposure = 1;
    outputColorSpace = "";
    shadowMap = { enabled: false };
    info = {
      autoReset: true,
      reset() {},
      render: { calls: 0, triangles: 0 },
      memory: { geometries: 0, textures: 0 },
      programs: [] as unknown[],
    };
    constructor(params?: { canvas?: HTMLCanvasElement }) {
      this.canvas = params?.canvas ?? document.createElement("canvas");
    }
    setClearColor() {}
    setPixelRatio(dpr: number) {
      this.pixelRatio = dpr;
    }
    getPixelRatio() {
      return this.pixelRatio;
    }
    setSize(width: number, height: number) {
      this.canvas.width = Math.floor(width * this.pixelRatio);
      this.canvas.height = Math.floor(height * this.pixelRatio);
    }
    render() {}
    dispose() {}
  }
  return {
    ...actual,
    WebGLRenderer: StubWebGLRenderer,
  };
});

import { projectWorldAdmiralActor, readWorldAdmiralSnapshot } from "../../admiral/shared/admiral-actor.js";
import { ADMIRAL_TALK_AWAY, type AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { DEFAULT_AVATAR_FUZZ } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import type { SocketLike } from "../../../slots/index.js";

import {
  COMPANION_ACTIVE_TARGET_FPS,
  COMPANION_CALM_FRAME_INTERVAL_MS,
  COMPANION_CALM_TARGET_FPS,
  COMPANION_DRAG_THRESHOLD_PX,
  COMPANION_IDLE_FRAME_INTERVAL_MS,
  COMPANION_IDLE_TARGET_FPS,
  COMPANION_STILL_LOOP_SEC,
  createCompanion3dRuntime,
  type Companion3dRuntimeHandle,
  type CompanionSceneRendererAdapter,
} from "../client/companion-3d-runtime.js";
import { readAdmiralBerth } from "../client/admiral-berth.js";
import { createAdmiralSpeechReader } from "../client/admiral-speech.js";
import { createCompanionAdmiralSource } from "../client/companion-admiral-source.js";
import { mountCompanionOverlay } from "../client/companion-overlay-stage.js";
import {
  computeSafeRoamBounds,
  createCompanionRoamSimulation,
  hasClearKeepOutPosition,
} from "../client/companion-roam-simulation.js";
import type {
  CompanionAdmiralSpec,
  CompanionChatRequest,
  CompanionHostTransport,
  CompanionSavedPosition,
  CompanionWorkArea,
} from "../shared/companion-types.js";

function createFakeCompanionEventsSocket(): {
  readonly socket: SocketLike;
  readonly push: (chunk: string) => void;
  readonly close: () => void;
} {
  let readyState: 0 | 1 | 2 | 3 = 1;
  let onmessage: SocketLike["onmessage"] = null;
  let onclose: SocketLike["onclose"] = null;
  let onerror: SocketLike["onerror"] = null;
  const pending: string[] = [];
  const emitFrame = (frame: string): void => {
    if (readyState !== 1) return;
    if (onmessage) onmessage({ data: frame });
    else pending.push(frame);
  };
  const socket: SocketLike = {
    get readyState() { return readyState; },
    get onmessage() { return onmessage; },
    set onmessage(handler) {
      onmessage = handler;
      if (handler && pending.length > 0) {
        for (const frame of pending.splice(0)) handler({ data: frame });
      }
    },
    get onclose() { return onclose; },
    set onclose(handler) { onclose = handler; },
    get onerror() { return onerror; },
    set onerror(handler) { onerror = handler; },
    send() {},
    close() {
      if (readyState === 3) return;
      readyState = 3;
      onclose?.({ code: 1000, reason: "" });
    },
  };
  return {
    socket,
    push(chunk: string) {
      for (const block of chunk.split(/\r?\n\r?\n/u)) {
        let ev = "message";
        const dataLines: string[] = [];
        for (const line of block.split(/\r?\n/u)) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length === 0) continue;
        emitFrame(encodeConsoleEventFrame(ev, JSON.parse(dataLines.join("\n"))));
      }
    },
    close() {
      if (readyState === 3) return;
      readyState = 3;
      onclose?.({ code: 1006, reason: "" });
    },
  };
}

function makeAdmiral(star: CompanionAdmiralSpec["admiralStarState"] = "idle"): CompanionAdmiralSpec {
  return {
    ...projectWorldAdmiralActor(readWorldAdmiralSnapshot({ star: { state: star }, delegations: [] })),
    name: "제독",
    connectionId: "home-1",
  };
}

function makeFakeCanvas(): HTMLCanvasElement {
  return {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as HTMLCanvasElement;
}

function createFakeClock() {
  let nowMs = 1_000;
  let nextRafId = 1;
  let nextTimerId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { readonly dueAt: number; readonly fn: () => void }>();

  const requestAnimationFrameImpl = (cb: FrameRequestCallback): number => {
    const id = nextRafId;
    nextRafId += 1;
    rafQueue.set(id, cb);
    return id;
  };

  const cancelAnimationFrameImpl = (id: number): void => {
    rafQueue.delete(id);
  };

  const setTimeoutImpl = ((fn: () => void, ms?: number) => {
    const id = nextTimerId;
    nextTimerId += 1;
    timers.set(id, { dueAt: nowMs + Math.max(0, ms ?? 0), fn });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof globalThis.setTimeout;

  const clearTimeoutImpl = ((id: ReturnType<typeof setTimeout>) => {
    timers.delete(id as unknown as number);
  }) as unknown as typeof globalThis.clearTimeout;

  const flushRaf = (stepMs = 16, frameTimeLagMs = 0): number => {
    nowMs += stepMs;
    const pending = [...rafQueue.entries()];
    rafQueue.clear();
    const frameTimeMs = nowMs - Math.max(0, frameTimeLagMs);
    for (const [, cb] of pending) {
      cb(frameTimeMs);
    }
    return pending.length;
  };

  const advanceTimers = (deltaMs: number): number => {
    nowMs += deltaMs;
    let fired = 0;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.dueAt <= nowMs) {
        timers.delete(id);
        entry.fn();
        fired += 1;
      }
    }
    return fired;
  };

  return {
    nowImpl: () => nowMs,
    requestAnimationFrameImpl,
    cancelAnimationFrameImpl,
    setTimeoutImpl,
    clearTimeoutImpl,
    flushRaf,
    advanceTimers,
    pendingRafCount: () => rafQueue.size,
    pendingTimerCount: () => timers.size,
  };
}

// A behavior can finish while the shared rig keeps rendering. Sample at least one
// frame because an input or timer may have changed the simulation since the last tick.
function advanceUntilRest(
  clock: ReturnType<typeof createFakeClock>,
  runtime: ReturnType<typeof createCompanion3dRuntime>,
  onFrame?: () => void,
): void {
  for (let i = 0; i < 160; i += 1) {
    if (clock.pendingRafCount() === 0 && runtime.getPerfStats().renderState === "calm-motion") {
      clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
      expect(clock.flushRaf(0)).toBe(1);
    } else {
      expect(clock.flushRaf(50)).toBe(1);
    }
    onFrame?.();
    if (runtime.getPerfStats().renderState === "idle-animating") return;
  }
  throw new Error("behavior did not settle");
}

function createMockRendererAdapter() {
  /** 각 프레임에 제독을 그렸는지. */
  const renderCalls: boolean[] = [];
  const rigTimes: number[] = [];
  const disposeSpy = vi.fn();
  const adapter: CompanionSceneRendererAdapter = {
    resize: vi.fn(),
    render(pose, context) {
      renderCalls.push(pose !== null);
      rigTimes.push(context.elapsedSec);
      return {
        info: { calls: 1, triangles: 12, geometries: 1, textures: 0, programs: 1 },
        projection: pose && { hitX: pose.hitX, hitY: pose.hitY, hitRadius: pose.hitRadius },
      };
    },
    dispose: disposeSpy,
  };
  return { adapter, renderCalls, rigTimes, disposeSpy };
}

function seededRandom(seed: number): () => number {
  let value = seed;
  return () => {
    value = (value * 9301 + 49297) % 233280;
    return value / 233280;
  };
}

describe("desktop companion Admiral", () => {
  it("shows only the home Admiral, follows its questions, and leaves the desktop when it is turned off", async () => {
    const sockets = new Map<string, ReturnType<typeof createFakeCompanionEventsSocket>>();
    const transport: CompanionHostTransport = {
      async request(connectionId, path) {
        if (path === "/api/v1/settings/global") return Response.json({ experiments: { admiral: true } });
        if (path === "/api/v1/admiral/state") {
          return Response.json({ star: { state: connectionId === "home-1" ? "idle" : "working" }, delegations: [] });
        }
        return new Response("not found", { status: 404 });
      },
      async openEventsSocket(connectionId) {
        const fake = createFakeCompanionEventsSocket();
        sockets.set(connectionId, fake);
        return fake.socket;
      },
    };
    const seen: Array<string | null> = [];
    const source = createCompanionAdmiralSource({
      homeConnectionId: "home-1",
      connections: [
        { id: "remote-1", kind: "remote", label: "Lab" },
        { id: "home-1", kind: "home", label: "Home" },
      ],
      transport,
      onAdmiralChanged: (admiral) => { seen.push(admiral?.connectionId ?? null); },
    });
    expect(source.isSettled()).toBe(false);
    await vi.waitFor(() => expect(source.isSettled()).toBe(true));
    expect(source.getAdmiral()).toMatchObject({ connectionId: "home-1", admiralStarState: "idle", askCount: 0 });

    const delegate = (id: string, asks: number): void => sockets.get(id)!.push(`event: admiral\ndata: ${JSON.stringify({
      op: "delegation",
      star: { state: asks ? "attention" : "idle" },
      delegation: { id: "d1", commodoreId: "c1", openAsks: Array.from({ length: asks }, (_, i) => ({ id: `ask-${i}` })) },
    })}\n\n`);
    delegate("remote-1", 3);
    expect(source.getAdmiral()?.askCount).toBe(0);
    delegate("home-1", 2);
    expect(source.getAdmiral()).toMatchObject({ askCount: 2, admiralStarState: "attention" });

    // Following another server shows that server's Admiral right away; nothing of the home one stays.
    source.setServerConnectionId("remote-1");
    expect(source.getAdmiral()).toMatchObject({ connectionId: "remote-1", askCount: 3 });
    source.setServerConnectionId(null);
    expect(source.getAdmiral()).toMatchObject({ connectionId: "home-1", askCount: 2 });

    sockets.get("home-1")!.push(`event: settings:experiments\ndata: ${JSON.stringify({ experiments: { admiral: false } })}\n\n`);
    expect(source.getAdmiral()).toBeNull();
    expect(new Set(seen)).toEqual(new Set([null, "home-1", "remote-1"]));
    source.dispose();
  });

  it("gathers everything waiting for the person from every server, once each and most urgent first", async () => {
    const ask = (id: string) => ({ id, at: 5, reason: "", objectiveId: null, questions: [{ id: "q", text: `Question ${id}`, multiSelect: false, options: [] }] });
    const held = (id: string) => ({
      id, commodoreId: "c1", title: `Goal ${id}`, awaitingReview: true, personHolds: [{ target: "review", reason: "", at: 1 }],
    });
    const sockets = new Map<string, ReturnType<typeof createFakeCompanionEventsSocket>>();
    const transport: CompanionHostTransport = {
      async request(connectionId, path) {
        if (path === "/api/v1/settings/global") return Response.json({ experiments: { admiral: connectionId !== "off-1" } });
        if (path === "/api/v1/admiral/state") {
          return Response.json({ star: { state: "idle" }, delegations: connectionId === "home-1"
            ? [{ id: "d1", commodoreId: "c1", commodoreAlias: "Bori", status: "waiting_input", updatedAt: 1, openAsks: [ask("shared")] }]
            : [{ id: "d2", commodoreId: "r1", commodoreAlias: "Lab", status: "waiting_input", updatedAt: 9, openAsks: [ask("far")] }] });
        }
        if (connectionId === "remote-1") return Response.json({ commodores: [] });
        if (path === "/api/v1/commodore/list") return Response.json({ commodores: [{ commodoreId: "c1", alias: "Bori", label: "Bori" }] });
        // The same question is on both the delegation and its Commodore.
        if (path === "/api/v1/commodore/state") return Response.json({ state: { asks: [ask("shared"), ask("direct"), { ...ask("done"), settled: { at: 1 } }] } });
        if (path === "/api/v1/objectives/state") return Response.json({ objectives: [held("g1")] });
        return new Response("not found", { status: 404 });
      },
      async openEventsSocket(connectionId) {
        const fake = createFakeCompanionEventsSocket();
        sockets.set(connectionId, fake);
        return fake.socket;
      },
    };
    const finished: Array<{ title: string }> = [];
    const source = createCompanionAdmiralSource({
      homeConnectionId: "home-1",
      connections: [
        { id: "home-1", kind: "home", label: "Home" }, { id: "remote-1", kind: "remote", label: "Lab PC" }, { id: "off-1", kind: "remote", label: "Off" },
      ],
      transport,
      onWorkFinished: (work) => { finished.push({ title: work.title }); },
    });
    const list = () => source.getNotices().map(({ connectionId, kind, id }) => `${connectionId} ${kind} ${id}`);
    await vi.waitFor(() => expect(list()).toEqual([
      "home-1 ask d1:shared", "home-1 ask c1:direct", "remote-1 ask d2:far", "home-1 review g1",
    ]));
    expect(source.getNotices().map(({ server }) => server)).toEqual([null, null, "Lab PC", null]);

    const push = (event: string, data: unknown): void => sockets.get("home-1")!.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    push("approval:state", { requests: [
      { id: "desc", type: "commodore.description", status: "pending", createdAt: 1, payload: { targetId: "c1" } },
      { id: "use", type: "computer.use", status: "pending", createdAt: 9, expiresAt: Date.now() + 60_000, payload: { objectiveId: "g1" } },
    ] });
    expect(list().slice(0, 2)).toEqual(["home-1 approval use", "home-1 approval desc"]);
    expect(source.getNotices()[0]!.title).toContain("Goal g1");
    // Answered anywhere else, each one leaves on its own.
    push("commodore", { op: "state", change: "asks", commodoreId: "c1", theaterIds: [], state: { alias: "Bori", asks: [ask("shared")] } });
    push("objectives:objective", { op: "remove", commodoreId: "c1", objectiveId: "g1" });
    push("approval:state", { requests: [] });
    expect(list()).toEqual(["home-1 ask d1:shared", "remote-1 ask d2:far"]);

    // Structured brief headings (# 목표 / # Goal) never leak into failure notices or finished-work titles.
    push("admiral", {
      op: "delegation",
      delegation: {
        id: "d-ko-fail", commodoreId: "c1", commodoreAlias: "Bori", status: "failed", needsAttention: true, updatedAt: 20,
        request: "# 목표\n결제 오류 확인\n- 로그 점검\n\n# 배경\n지연 발생",
      },
    });
    const koNotice = source.getNotices().find((n) => n.id === "d-ko-fail");
    expect(koNotice?.title).toContain("결제 오류 확인");
    expect(koNotice?.title).not.toContain("목표");
    push("admiral", {
      op: "delegation",
      delegation: {
        id: "d-en-done", commodoreId: "c1", commodoreAlias: "Bori", status: "completed", needsAttention: false, updatedAt: 25, completedAt: 25,
        request: "# Goal\nFix auth refresh\n\n# Context\nUsers hit 401",
      },
    });
    expect(finished.at(-1)?.title).toBe("Fix auth refresh");
    source.dispose();
  });

  it("walks in from the corner when a buddy and halo need space without enlarging the hit circle", () => {
    const sim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1280, height: 800, scaleFactor: 1 },
      { initialPosition: { xRatio: 0, yRatio: 0 }, walkSpeedPxPerSec: 120 },
    );
    const actor = makeAdmiral();
    sim.syncAdmiral(actor);
    const prev = sim.getSafeBounds();
    sim.syncAdmiral({ ...actor, outfit: { buddy: "sky-comet", halo: "sky-galaxy" } });
    const next = sim.getSafeBounds();
    expect(next.hitRadiusPx).toBe(prev.hitRadiusPx);
    expect(next.minX).toBeGreaterThan(next.actorSizePx);
    expect(next.minY).toBeGreaterThan(next.actorSizePx * 1.7);
    sim.step(.016);
    expect(sim.getPose()!.x).toBeGreaterThan(prev.minX);
    expect(sim.getPose()!.x).toBeLessThan(next.minX);
    for (let i = 0; i < 120; i++) sim.step(.016);
    expect(sim.getPose()).toMatchObject({ x: next.minX, y: next.minY, moving: false });
  });

  it("walks inside the safe area on its own only while idle, and keeps its place when the display shrinks", () => {
    const sim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 },
      { walkSpeedPxPerSec: 400, restMinMs: 400, restMaxMs: 500, random: seededRandom(0.23) },
    );
    sim.syncAdmiral(makeAdmiral());
    const expectInside = (): void => {
      const pose = sim.getPose()!;
      const bounds = sim.getSafeBounds();
      expect(pose.x).toBeGreaterThanOrEqual(bounds.minX);
      expect(pose.x).toBeLessThanOrEqual(bounds.maxX);
      expect(pose.y).toBeGreaterThanOrEqual(bounds.minY);
      expect(pose.y).toBeLessThanOrEqual(bounds.maxY);
      // Neither the first place nor any step of a walk enters the middle of the screen.
      const { center } = bounds;
      expect(pose.x > center.minX + 0.5 && pose.x < center.maxX - 0.5 && pose.y > center.minY + 0.5 && pose.y < center.maxY - 0.5).toBe(false);
    };
    expectInside();
    const start = sim.getPose()!;
    let farthest = 0;
    for (let i = 0; i < 600; i += 1) {
      if (!sim.hasActiveMotion()) sim.startAutonomousBeat();
      sim.step(0.05);
      expectInside();
      farthest = Math.max(farthest, Math.hypot(sim.getPose()!.x - start.x, sim.getPose()!.y - start.y));
      if (i === 300) sim.setWorkArea({ x: 0, y: 0, width: 640, height: 480, scaleFactor: 1 });
    }
    expect(farthest).toBeGreaterThan(100);

    // Dropped in the middle, it stays there and then walks out without coming back.
    sim.setWorkArea({ x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 });
    sim.beginDrag(960, 500);
    sim.endDrag();
    expect(sim.getPose()).toMatchObject({ x: 960, y: 500 });
    let left = false;
    for (let i = 0; i < 400; i += 1) {
      if (!sim.hasActiveMotion()) sim.startWalk();
      sim.step(0.05);
      const { x, y } = sim.getPose()!;
      const { center } = sim.getSafeBounds();
      const inside = x > center.minX + 0.5 && x < center.maxX - 0.5 && y > center.minY + 0.5 && y < center.maxY - 0.5;
      if (left) expect(inside).toBe(false);
      left ||= !inside;
    }
    expect(left).toBe(true);

    for (const star of ["working", "attention", "complete"] as const) {
      sim.syncAdmiral(makeAdmiral(star));
      expect(sim.startWalk()).toBe(false);
      expect(sim.getPose()?.moving).toBe(false);
      expect(sim.nextRestDelayMs()).toBeNull();
    }
    sim.syncAdmiral(makeAdmiral());
    sim.setBehaviorPreferences({ actorSize: "auto", motionMode: "still", hideOnFullScreen: false, stillOnBattery: false, smoothMotion: false });
    expect(sim.startWalk()).toBe(false);
    // 가만히 있을 때도 사람은 옮길 수 있다.
    expect(sim.beginDrag(200, 200)).toBe(true);
    expect(sim.endDrag()).not.toBeNull();

    // 글이 처음 서 있던 세로줄을 끝까지 채우면 걷지 않는 제독도 옆 여백으로 한 번만 비킨다.
    const area = { x: 0, y: 0, width: 600, height: 800, scaleFactor: 1 };
    const text = { left: 100, top: 0, right: area.width, bottom: area.height, content: true };
    let visible = false;
    const narrow = createCompanionRoamSimulation(area, {
      random: seededRandom(0.23),
      keepOut: () => visible ? [text] : [],
    });
    narrow.syncAdmiral(makeAdmiral("working"));
    expect(narrow.getPose()!.x).toBeGreaterThan(text.left);
    visible = true;
    expect(narrow.leaveKeepOut()).toBe(true);
    const { x, y } = narrow.getPose()!;
    const bounds = narrow.getSafeBounds();
    expect(x).toBeGreaterThanOrEqual(bounds.minX);
    expect(x + bounds.hitRadiusPx).toBeLessThanOrEqual(text.left);
    expect(narrow.leaveKeepOut()).toBe(false);
    expect(narrow.getPose()).toMatchObject({ x, y, moving: false });

    // 구역 패널처럼 firm 구역이 열리면 기본 위치의 제독도 비켰다가 닫히면 원래 자리로 돌아온다.
    let panelOpen = false;
    const firmPanel = { left: 924, top: 56, right: 1268, bottom: 800, firm: true };
    const world = createCompanionRoamSimulation({ x: 0, y: 0, width: 1280, height: 800, scaleFactor: 1 }, {
      random: seededRandom(0.23),
      keepOut: () => panelOpen ? [firmPanel] : [],
    });
    world.syncAdmiral(makeAdmiral("idle"));
    const home = { x: world.getPose()!.x, y: world.getPose()!.y };
    expect(home.x).toBeGreaterThan(firmPanel.left);
    panelOpen = true;
    expect(world.leaveKeepOut()).toBe(true);
    expect(world.getPose()!.x + world.getSafeBounds().hitRadiusPx).toBeLessThanOrEqual(firmPanel.left);
    panelOpen = false;
    expect(world.leaveKeepOut()).toBe(true);
    expect(world.getPose()).toMatchObject(home);

    // 제독이 마지막 말에 답하지 못했거나 턴이 실패한 입안은 접었을 때 '개시할 수 있어요'로 표시하지 않는다.
    const ship = { id: "s1", commodoreId: "comm-1", goal: "배포 점검", items: [], why: "담당", wave: 1 };
    const basePlan = {
      id: "plan-1", rev: 1, name: "배포 점검", aim: "점검", ships: [ship], aside: [], moves: [],
      consults: [] as readonly never[], createdAt: 1000, updatedAt: 1000,
    };
    expect(readAdmiralBerth({ ...basePlan, talk: [{ id: "l1", at: 1000, by: "person", text: "짜 줘" }] }, false)?.ready).toBe(false);
    expect(readAdmiralBerth({
      ...basePlan,
      talk: [
        { id: "l1", at: 1000, by: "person", text: "짜 줘" },
        { id: "l2", at: 1100, by: "admiral", text: "준비됐어요" },
        { id: "l3", at: 1200, by: "person", text: "다시 정리해 줘" },
      ],
    }, false, true)?.ready).toBe(false);
    expect(readAdmiralBerth({
      ...basePlan,
      talk: [
        { id: "l1", at: 1000, by: "person", text: "짜 줘" },
        { id: "l2", at: 1100, by: "admiral", text: "준비됐어요" },
      ],
    }, false, true)?.ready).toBe(false);
    expect(readAdmiralBerth({
      ...basePlan,
      talk: [
        { id: "l1", at: 1000, by: "person", text: "짜 줘" },
        { id: "l2", at: 1100, by: "admiral", text: "준비됐어요" },
      ],
    }, false, false)?.ready).toBe(true);
  });

  it("grows where it stands, stays easy to press when small, and never covers a small screen", () => {
    const area = { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
    const sim = createCompanionRoamSimulation(area);
    sim.syncAdmiral(makeAdmiral());
    sim.beginDrag(500, 600);
    sim.endDrag();
    const resize = (actorSize: "auto" | number) => {
      sim.setBehaviorPreferences({ actorSize, motionMode: "calm", hideOnFullScreen: false, stillOnBattery: false, smoothMotion: false });
      return sim.getPose()!;
    };
    expect(sim.getPose()!.actorSizePx).toBe(45);
    expect(resize(30)).toMatchObject({ x: 500, y: 600, actorSizePx: 30, hitRadius: 22 });
    const large = resize(112);
    expect(large).toMatchObject({ x: 500, y: 600, actorSizePx: 112 });
    expect(large.hitRadius).toBeGreaterThan(56);
    sim.setWorkArea({ ...area, width: 960, height: 540 });
    expect(sim.getPose()!.actorSizePx).toBe(86);
    expect(resize("auto").actorSizePx).toBe(30);
  });

  it("labels a finished report only once it has settled and nothing is waiting for the person", async () => {
    vi.useFakeTimers();
    const container = document.body.appendChild(document.createElement("div"));
    const socket = createFakeCompanionEventsSocket();
    const push = async (event: string, data: unknown): Promise<void> => {
      await act(async () => { socket.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); });
    };
    const star = (state: string) => push("admiral", { op: "run", run: { phase: "idle" }, star: { state } });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const label = () => container.querySelector("[data-companion-report-ready]")?.textContent ?? null;
    let mounted: ReturnType<typeof mountCompanionOverlay> | undefined;
    try {
      await act(async () => {
        mounted = mountCompanionOverlay(container, {
          homeConnectionId: "home-1", workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
          visible: true, theme: "dark", locale: "en", talk: ADMIRAL_TALK_AWAY,
        }, {
          transport: {
            async request(_connectionId, path) {
              if (path === "/api/v1/settings/global") return Response.json({ experiments: { admiral: true } });
              if (path === "/api/v1/admiral/state") return Response.json({ star: { state: "complete" }, delegations: [] });
              return Response.json({ commodores: [] });
            },
            async openEventsSocket() { return socket.socket; },
          },
          initialRoamDelayMs: 60_000,
        });
      });
      await wait(3_500);
      expect(label()).toBeNull();
      // Writing the report briefly returns to work, so the label must not blink.
      await star("working");
      await star("complete");
      await wait(3_500);
      expect(label()).toBeNull();
      await wait(2_000);
      expect(label()).toBe("Report ready");
      await push("approval:state", { requests: [{ id: "a", type: "commodore.description", status: "pending", createdAt: 1, payload: {} }] });
      expect(label()).toBeNull();
      await push("approval:state", { requests: [] });
      expect(label()).toBe("Report ready");
      await star("idle");
      await wait(100);
      expect(label()).toBeNull();
    } finally {
      await act(async () => { mounted?.unmount(); });
      container.remove();
      vi.useRealTimers();
    }
  });

  it("names finished delegations in turn, then announces only the completed operation while chat is open", async () => {
    vi.useFakeTimers();
    const container = document.body.appendChild(document.createElement("div"));
    const socket = createFakeCompanionEventsSocket();
    const onTalk = vi.fn();
    const work = (id: string, status: string, extra: object = {}) => ({
      id, taskId: "t", commodoreId: "c", commodoreAlias: "Bori", request: "", objectiveTitle: `Goal ${id}`, status, needsAttention: false, createdAt: 1, updatedAt: 1, ...extra,
    });
    const event = (data: object) => act(async () => {
      socket.push(`event: admiral\ndata: ${JSON.stringify(data)}\n\n`);
    });
    const push = (delegation: object) => event({ op: "delegation", delegation, star: { state: "working" } });
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const text = () => container.querySelector("[data-companion-finished]")?.textContent ?? null;
    const mark = () => container.querySelector<HTMLButtonElement>("[data-companion-finished-mark]");
    let mounted: ReturnType<typeof mountCompanionOverlay> | undefined;
    try {
      await act(async () => {
        mounted = mountCompanionOverlay(container, {
          homeConnectionId: "home-1", workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
          visible: true, theme: "dark", locale: "en", talk: ADMIRAL_TALK_AWAY,
        }, {
          transport: {
            async request(_connectionId, path) {
              if (path === "/api/v1/settings/global") return Response.json({ experiments: { admiral: true } });
              if (path === "/api/v1/admiral/state") {
                return Response.json({ star: { state: "working" }, delegations: [work("old", "completed"), work("a", "working"), work("b", "working"), work("c", "working"), work("d", "working")] });
              }
              return Response.json({ commodores: [] });
            },
            async openEventsSocket() { return socket.socket; },
          },
          callbacks: { onTalk },
          initialRoamDelayMs: 60_000,
        });
      });
      await wait(100);
      expect(text()).toBeNull();
      await push(work("a", "completed", { completedAt: 3, summary: "- Fixed in [PR 12](https://example.test/12)\n- **Merged**" }));
      await push(work("b", "completed", { completedAt: 2 }));
      expect(text()).toBe("Goal aFixed in PR 12 · Merged");
      await wait(8_000);
      expect(text()).toBe("Goal b");
      expect(mark()).toBeNull();
      await wait(8_000);
      expect(text()).toBeNull();
      // A failure keeps its own badge, so it adds no second mark; the one left still opens what finished last.
      await push(work("c", "failed", { needsAttention: true, attentionReason: "Tests failed" }));
      expect(text()).toBe("Goal cFailedTests failed");
      await wait(8_000);
      await act(async () => { mark()!.click(); });
      expect(onTalk.mock.lastCall).toMatchObject([{ type: "pick", notice: { kind: "review", id: "a" } }, { connectionId: "home-1" }]);
      await act(async () => { mounted!.update({ talk: { ...ADMIRAL_TALK_AWAY, form: "chat" } }); });
      expect(mark()).toBeNull();
      // The chat acknowledges completion even while the person is reading older messages.
      const tour = { id: "tour", title: "Evening tour", delegationIds: ["e", "f"], status: "active" };
      const seats = { id: "seats", title: "Seat count", delegationIds: ["g"], status: "active" };
      await event({ op: "tasks", tasks: [seats, tour], star: { state: "working" } });
      await push(work("e", "completed", { taskId: tour.id, completedAt: 5 }));
      expect(text()).toBeNull();
      await push(work("f", "completed", { taskId: tour.id, completedAt: 6, summary: "Sold out" }));
      await push(work("g", "working", { taskId: seats.id }));
      const tasks = [{ ...seats, status: "completed", completedAt: 7 }, { ...tour, status: "completed", completedAt: 6 }];
      await event({ op: "tasks", tasks, star: { state: "complete" } });
      await event({ op: "tasks", tasks, star: { state: "idle" } });
      expect(text()).toBe("Evening tour");
      await wait(8_000);
      expect(text()).toBe("Seat count");
      // The task list arrived first. The late delegation must not announce the same operation again.
      await push(work("g", "completed", { taskId: seats.id, completedAt: 7 }));
      await wait(8_000);
      expect(text()).toBeNull();
      expect(mark()).toBeNull();
      await act(async () => { mounted!.update({ talk: ADMIRAL_TALK_AWAY }); });
      expect(mark()).toBeNull();
      // Nothing the previous server finished stays once the desktop follows another server.
      await push(work("d", "completed", { completedAt: 4 }));
      await wait(8_000);
      expect(mark()).not.toBeNull();
      await act(async () => { mounted!.update({ serverConnectionId: "wsl-1" }); });
      expect(mark()).toBeNull();
    } finally {
      await act(async () => { mounted?.unmount(); });
      container.remove();
      vi.useRealTimers();
    }
  });

  it("separates click from drag, stays exactly where it is dropped, and restores that place", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const passthroughLog: boolean[] = [];
    const requests: CompanionChatRequest[] = [];
    const positions: CompanionSavedPosition[] = [];
    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000 },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      callbacks: {
        onPointerPassthroughChange: (passthrough) => passthroughLog.push(passthrough),
        onOpenChat: (request) => requests.push(request),
        onPositionChange: (position) => positions.push(position),
      },
    });
    runtime.syncAdmiral(makeAdmiral());
    clock.flushRaf(16);
    const { hitX, hitY } = runtime.getPerfStats().admiral!;

    runtime.handlePointerMove(10, 10);
    expect(passthroughLog).toEqual([]);
    expect(runtime.handlePointerDown(hitX, hitY, 1)).toBe(true);
    runtime.handlePointerMove(hitX + COMPANION_DRAG_THRESHOLD_PX - 3, hitY + 1, 1);
    runtime.handlePointerUp(hitX + 2, hitY + 1, 1);
    expect(requests).toEqual([{
      connectionId: "home-1", anchor: { x: Math.round(hitX), y: Math.round(hitY), actorSize: 35 }, openAsk: false,
    }]);
    runtime.setSelected(false);
    advanceUntilRest(clock, runtime);

    // 가장자리 바로 옆에 놓아도 미끄러지지 않는다.
    const before = runtime.getPerfStats().admiral!;
    passthroughLog.length = 0;
    runtime.handlePointerDown(before.hitX, before.hitY, 2);
    runtime.handlePointerMove(70, 300, 2);
    runtime.handlePointerLeave();
    runtime.syncExternalPointer({ x: 600, y: 10 });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    expect(passthroughLog).not.toContain(true);
    runtime.handlePointerUp(70, 300, 2);
    const dropped = runtime.getPerfStats().admiral!;
    advanceUntilRest(clock, runtime);
    expect(runtime.getPerfStats().admiral).toMatchObject({ x: dropped.x, y: dropped.y });
    expect(requests).toHaveLength(1);
    expect(positions).toHaveLength(1);
    runtime.dispose();

    const area: CompanionWorkArea = { x: 0, y: 0, width: 2400, height: 1600, scaleFactor: 1 };
    const restored = createCompanionRoamSimulation(area, { initialPosition: positions[0]! });
    restored.syncAdmiral(makeAdmiral());
    expect(restored.getPose()!.x / area.width).toBeCloseTo(dropped.x / 1200, 2);
    expect(restored.getPose()!.y / area.height).toBeCloseTo(dropped.y / 800, 2);

    // 채팅을 다른 창에 그리는 호스트에서는 떠나는 제독이 인사 없이 선 자세로 돌아온 뒤에 알린다. 하던 인사도 한 장에 끊지 않는다.
    const drawn: { readonly liftY: number; readonly expression: string }[] = [];
    const stood = vi.fn();
    const calls: CompanionChatRequest[] = [];
    const desktop = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000 },
      createRendererAdapter: () => ({
        ...adapter,
        render(pose, context) {
          if (pose) drawn.push({ liftY: pose.liftY, expression: pose.expression });
          const result = adapter.render(pose, context);
          return { ...result, projection: pose && { hitX: pose.hitX, hitY: pose.hitY - pose.liftY * 20, hitRadius: pose.hitRadius, restY: pose.hitY } };
        },
      }),
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      callbacks: { onOpenChat: (request) => calls.push(request) },
      onStood: stood,
    });
    desktop.syncAdmiral(makeAdmiral());
    clock.flushRaf(16);
    const { restY } = desktop.getPerfStats().admiral!;
    desktop.setSelected(true);
    for (let i = 0; i < 12; i += 1) clock.flushRaf(17);
    const greeting = drawn.at(-1)!;
    expect(greeting).toMatchObject({ expression: "happy" });
    expect(greeting.liftY).toBeGreaterThan(0.1);
    // 뛰어오른 채 불려도 떠날 자리는 선 높이다.
    desktop.openChat("chat");
    expect(calls[0]!.anchor.y).toBe(Math.round(restY));
    drawn.length = 0;
    desktop.setSelected(true, true);
    for (let i = 0; i < 20; i += 1) clock.flushRaf(17);
    expect(stood).toHaveBeenCalledTimes(1);
    expect(drawn.at(-1)).toEqual({ liftY: 0, expression: "normal" });
    const drops = drawn.map(({ liftY }, i) => (drawn[i - 1]?.liftY ?? greeting.liftY) - liftY);
    expect(Math.max(...drops)).toBeLessThan(greeting.liftY / 2);
    desktop.dispose();
  });

  it("reads the Admiral's yarn texture once per change, drops late settings responses, and stays quiet while hidden", async () => {
    let fuzz = 0.65;
    let held: Array<(res: Response) => void> | null = null;
    const paths: string[] = [];
    const json = (data: unknown): Response => new Response(JSON.stringify(data), { status: 200 });
    const transport: CompanionHostTransport = {
      async request(_connectionId, path) {
        paths.push(path);
        if (path !== "/api/v1/settings/global") return new Response("not found", { status: 404 });
        if (held) return new Promise<Response>((resolve) => { held!.push(resolve); });
        return json({ avatarFuzz: fuzz, experiments: { admiral: false } });
      },
      openEventsSocket: async () => createFakeCompanionEventsSocket().socket,
    };
    const emitted: number[] = [];
    const source = createCompanionAdmiralSource({
      homeConnectionId: "home-1", transport, onAvatarFuzzChanged: (next) => { emitted.push(next); },
    });
    await vi.waitFor(() => expect(source.getAvatarFuzz()).toBe(0.65));
    await source.refreshNow();
    expect(emitted).toEqual([0.65]);

    held = [];
    paths.length = 0;
    source.invalidateAppearance("avatarFuzz");
    source.invalidateAppearance("avatarFuzz");
    expect(paths).toEqual(["/api/v1/settings/global", "/api/v1/settings/global"]);
    held[1]!(json({ avatarFuzz: 0.45 }));
    await vi.waitFor(() => expect(source.getAvatarFuzz()).toBe(0.45));
    held[0]!(json({ avatarFuzz: 0.95 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(source.getAvatarFuzz()).toBe(0.45);

    held = [];
    source.invalidateAppearance("avatarFuzz");
    source.setVisible(false);
    paths.length = 0;
    source.invalidateAppearance("avatarFuzz");
    held[0]!(json({ avatarFuzz: 0.95 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(paths).toEqual([]);
    expect(source.getAvatarFuzz()).toBe(0.45);

    held = null;
    fuzz = 0.25;
    source.setVisible(true);
    await vi.waitFor(() => expect(source.getAvatarFuzz()).toBe(0.25));
    source.setHomeConnectionId(null);
    expect(emitted).toEqual([0.65, 0.45, 0.25, DEFAULT_AVATAR_FUZZ]);
    source.dispose();
  });

  it("draws 60 frames a second on any display during a drag, and at all times with smooth motion on", () => {
    const drawn = (hz: number, smoothMotion: boolean, scene: "drag" | "rest" | "walk" | "still" | "still-drag" | "battery" | "reduced"): number => {
      const clock = createFakeClock();
      const { adapter } = createMockRendererAdapter();
      const runtime = createCompanion3dRuntime({
        canvas: makeFakeCanvas(),
        workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
        visible: true,
        batteryStillActive: scene === "battery",
        initialRoamDelayMs: 60_000,
        roamConfig: { walkSpeedPxPerSec: 40, restMinMs: 60_000, restMaxMs: 60_000, random: seededRandom(7) },
        createRendererAdapter: () => adapter,
        requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
        cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
        setTimeoutImpl: clock.setTimeoutImpl,
        clearTimeoutImpl: clock.clearTimeoutImpl,
        nowImpl: clock.nowImpl,
        exposeWindowPerf: false,
      });
      const motionMode = scene.startsWith("still") || scene === "battery" ? "still" : "calm";
      runtime.setBehaviorPreferences({ actorSize: "auto", motionMode, hideOnFullScreen: false, stillOnBattery: true, smoothMotion });
      runtime.setReducedMotion(scene === "reduced");
      runtime.syncAdmiral(makeAdmiral());
      const vsync = (): void => { clock.advanceTimers(1000 / hz); clock.flushRaf(0); };
      for (let i = 0; i < hz; i += 1) vsync();
      const { hitX, hitY } = runtime.getPerfStats().admiral!;
      if (scene.endsWith("drag")) expect(runtime.handlePointerDown(hitX, hitY, 1)).toBe(true);
      if (scene === "walk") expect(runtime.startWalkNow()).toBe(true);
      const before = runtime.getPerfStats().framesRendered;
      for (let i = 1; i <= hz; i += 1) {
        if (scene.endsWith("drag")) runtime.handlePointerMove(hitX - (200 * i) / hz, hitY, 1);
        vsync();
      }
      const frames = runtime.getPerfStats().framesRendered - before;
      runtime.dispose();
      return frames;
    };
    for (const hz of [60, 75, 120, 144, 165]) {
      expect(Math.abs(drawn(hz, false, "drag") - 60), `${hz}Hz drag, off`).toBeLessThanOrEqual(1);
      expect(Math.abs(drawn(hz, true, "drag") - 60), `${hz}Hz drag, on`).toBeLessThanOrEqual(1);
    }
    for (const scene of ["rest", "walk", "still", "still-drag", "battery", "reduced"] as const) {
      expect(Math.abs(drawn(75, true, scene) - 60), `${scene}, on`).toBeLessThanOrEqual(1);
    }
    expect(drawn(75, false, "rest")).toBeLessThanOrEqual(14);
    expect(drawn(75, false, "walk")).toBeLessThanOrEqual(22);
  });

  it("keeps one rig clock through rests and behavior changes; suspends when hidden or empty", () => {
    const clock = createFakeClock();
    const { adapter, renderCalls, rigTimes, disposeSpy } = createMockRendererAdapter();
    let seed = 0.35;
    const deterministicRandom = (): number => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 500,
      roamConfig: {
        walkSpeedPxPerSec: 600,
        restMinMs: 5_000,
        restMaxMs: 5_000,
        settleDurationSec: 0.12,
        random: deterministicRandom,
      },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
    });

    const spec = makeAdmiral();
    runtime.syncAdmiral(spec);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");
    expect(runtime.getPerfStats().idleThrottled).toBe(true);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_IDLE_TARGET_FPS);
    const { x, y } = runtime.getPerfStats().admiral!;
    const framesBeforeIdleBurst = runtime.getPerfStats().framesRendered;
    const rafTicksBeforeIdleBurst = runtime.getPerfStats().rafTicks;
    // P1: 정지 유휴 구간에서는 매 프레임 rAF를 예약하지 않고 setTimeout(~12Hz)으로만 깨어난다.
    expect(clock.pendingRafCount()).toBe(0);
    expect(clock.pendingTimerCount()).toBe(2); // roamTimer + idleWakeTimer
    // 16ms 간격으로 rAF를 플러시해도 예약된 rAF가 없어 0회 공회전한다.
    expect(clock.flushRaf(16)).toBe(0);
    // ~415ms 동안 12Hz 유휴 타이머 각성을 시뮬레이션하면 rAF와 WebGL 렌더가 모두 ~12Hz 이하로 유지된다.
    for (let i = 0; i < 5; i += 1) {
      clock.advanceTimers(COMPANION_IDLE_FRAME_INTERVAL_MS);
      expect(clock.pendingRafCount()).toBe(1);
      expect(clock.flushRaf(0)).toBe(1);
      expect(runtime.getPerfStats().admiral!).toMatchObject({ x, y, moving: false });
      expect(clock.pendingRafCount()).toBe(0);
    }
    const idlePerf = runtime.getPerfStats();
    const idleFrames = idlePerf.framesRendered - framesBeforeIdleBurst;
    const idleTicks = idlePerf.rafTicks - rafTicksBeforeIdleBurst;
    expect(idleTicks).toBe(5);
    expect(idleFrames).toBe(5);
    expect(idlePerf.idleThrottled).toBe(true);
    expect(idlePerf.targetFps).toBe(COMPANION_IDLE_TARGET_FPS);
    expect(rigTimes.at(-1)! - rigTimes.at(-2)!).toBeGreaterThanOrEqual(COMPANION_IDLE_FRAME_INTERVAL_MS / 1000 - 0.005);

    // 호버 시 대기 중인 83ms 유휴 타이머를 즉시 취소하고 다음 프레임에 반응 지연 없이 활성 루프로 복귀한다.
    const actorBeforeHover = idlePerf.admiral!;
    runtime.handlePointerMove(actorBeforeHover.hitX, actorBeforeHover.hitY);
    expect(clock.pendingRafCount()).toBe(1);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().idleThrottled).toBe(false);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_ACTIVE_TARGET_FPS);
    const framesAtHover = runtime.getPerfStats().framesRendered;
    clock.flushRaf(16);
    expect(runtime.getPerfStats().framesRendered).toBe(framesAtHover + 1);

    runtime.handlePointerMove(10, 10);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().idleThrottled).toBe(true);
    expect(clock.pendingRafCount()).toBe(0);
    // 앞서 진행한 idle + hover + high-Hz 구간이 500ms 초기 배회 타이머를 이미 지났으므로 새 배회를 시작한다.
    expect(runtime.startWalkNow()).toBe(true);
    clock.flushRaf(50);
    expect(runtime.getPerfStats().renderState).toBe("calm-motion");
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_CALM_TARGET_FPS);
    advanceUntilRest(clock, runtime);
    runtime.stopRoamNow();
    expect(clock.flushRaf(16)).toBe(0);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");

    // 숨김(setVisible(false)) 시 이동 중이더라도 즉시 rAF와 배회 타이머가 모두 중단된다.
    expect(runtime.startWalkNow()).toBe(true);
    expect(runtime.getPerfStats().admiral?.moving).toBe(true);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    clock.flushRaf(50);
    expect(runtime.getPerfStats().renderState).toBe("calm-motion");
    expect(runtime.getPerfStats().rafActive).toBe(true);
    const framesBeforeHide = runtime.getPerfStats().framesRendered;

    runtime.setVisible(false);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(runtime.getPerfStats().renderState).toBe("hidden-stopped");
    expect(clock.pendingRafCount()).toBe(0);
    expect(clock.pendingTimerCount()).toBe(0);

    // 숨김 상태에서 장시간 지나도 프레임 0 증가.
    clock.advanceTimers(30_000);
    expect(clock.flushRaf(16)).toBe(0);
    expect(runtime.getPerfStats().framesRendered).toBe(framesBeforeHide);

    const lastVisibleTime = rigTimes.at(-1);
    runtime.setVisible(true);
    expect(clock.flushRaf(16)).toBe(1);
    expect(rigTimes.at(-1)).toBe(lastVisibleTime); // no catch-up for the hidden interval
    runtime.setPaused(true);
    expect(clock.pendingRafCount()).toBe(0);
    expect(clock.pendingTimerCount()).toBe(0);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    runtime.setPaused(false);
    expect(clock.flushRaf(16)).toBe(1);
    runtime.syncAdmiral(null);
    expect(clock.flushRaf(16)).toBe(1);
    expect(renderCalls.at(-1)).toBe(false); // clear the last silhouette once
    expect(runtime.getPerfStats().renderState).toBe("empty-stopped");
    expect(clock.pendingTimerCount()).toBe(0);
    expect(clock.flushRaf(16)).toBe(0);
    runtime.syncAdmiral(spec);
    expect(clock.flushRaf(16)).toBe(1);
    expect(renderCalls.at(-1)).toBe(true);
    runtime.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(clock.pendingRafCount()).toBe(0);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("reports a resting external cursor again once the Admiral appears under it", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const reports: boolean[] = [];
    const start = () => createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 30, width: 2560, height: 1284, scaleFactor: 2 },
      visible: true,
      initialRoamDelayMs: 60_000,
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      onExternalPointer: (_point, onActor) => reports.push(onActor),
    });
    const probe = start();
    probe.syncAdmiral(makeAdmiral());
    clock.flushRaf(16);
    const { hitX: x, hitY: y } = probe.getPerfStats().admiral!;
    probe.dispose();

    // The desktop host reads the cursor before the Admiral has loaded, and says nothing more while it rests.
    const runtime = start();
    runtime.syncExternalPointer({ x, y });
    expect(reports).toEqual([false]);
    runtime.syncAdmiral(makeAdmiral());
    clock.flushRaf(16);
    clock.flushRaf(16);
    expect(reports).toEqual([false, true]);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    runtime.dispose();
  });

  it("pairs a reply with a message the running turn took in, and with one that waited for the next turn", () => {
    const said = (seq: number, text: string) => ({ op: "transcript", entry: { seq, kind: "message", text } });
    const answered = (turnId: string, text: string) => ({ op: "transcript", entry: { kind: "text", turnId, text } });
    const ended = (turnId: string) => ({ op: "transcript", entry: { kind: "result", turnId, outcome: "ok" } });
    const running = (messageSeq: number) => ({ op: "run", run: { phase: "turn", messageSeq } });
    const live = (turnId: string) => ({ op: "live", event: { kind: "text-delta", turnId, text: "" } });
    const read = (events: readonly unknown[]) => events.map(createAdmiralSpeechReader()).filter((speech) => speech?.kind !== "said" && speech);

    expect(read([
      said(1, "A"), running(1), live("t1"), said(2, "B"), answered("t1", "about A"), running(2), answered("t1", "about B"), ended("t1"),
    ])).toEqual([{ kind: "replied", text: "about B" }]);
    expect(read([
      said(1, "A"), running(1), live("t1"), said(2, "B"), answered("t1", "about A"), ended("t1"),
      running(2), live("t2"), answered("t2", "about B"), ended("t2"),
    ])).toEqual([{ kind: "replied", text: "about B" }]);
    // 사령관의 답으로 합친 글은 새 말이 없어도 알리고, 그 사이 온 말의 답으로 세지 않는다.
    const merged = { op: "transcript", entry: { kind: "text", turnId: "t2", text: "merged", answer: { questionIds: ["q"], asked: [], fixes: [{ before: "a", after: "b" }] } } };
    expect(read([
      said(1, "A"), running(1), answered("t1", "about A"), ended("t1"), said(2, "B"), merged, ended("t2"), answered("t3", "about B"), ended("t3"),
    ])).toEqual([{ kind: "replied", text: "about A" }, { kind: "relayed", text: "merged", fixes: 1 }, { kind: "replied", text: "about B" }]);
  });

  it("keeps hover and click unlocked across DOM mouseleave/blur while external cursor remains inside overlay, and restores click-through on empty move or external exit", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const passthroughLog: boolean[] = [];
    const selections: CompanionChatRequest[] = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 30, width: 2560, height: 1284, scaleFactor: 2 },
      visible: true,
      initialRoamDelayMs: 60_000,
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      callbacks: {
        onPointerPassthroughChange: (passthrough) => passthroughLog.push(passthrough),
        onOpenChat: (selection) => selections.push(selection),
      },
    });

    runtime.syncAdmiral(makeAdmiral());
    clock.flushRaf(16);
    const actor = runtime.getPerfStats().admiral!;

    // 1. 호스트 외부 커서 동기화가 몸통 위에 진입해 클릭 통과를 해제한다.
    runtime.syncExternalPointer({ x: actor.hitX, y: actor.hitY });
    expect(runtime.getPerfStats().admiral?.hovered).toBe(true);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);

    // 2. 커서가 정지해 추가 companion.pointerChanged가 오지 않는 동안 DOM mouseleave/blur가 들어와도
    //    외부 커서가 오버레이 안에 있는 한 hover·passthrough=false가 무너지지 않아 네이티브 클릭이 성립한다.
    passthroughLog.length = 0;
    runtime.handlePointerLeave();
    runtime.handlePointerCancel();
    runtime.handlePointerLeave();
    clock.flushRaf(16);
    expect(runtime.getPerfStats().admiral?.hovered).toBe(true);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    expect(passthroughLog).toEqual([]);

    expect(runtime.handlePointerDown(actor.hitX, actor.hitY, 1)).toBe(true);
    expect(runtime.handlePointerUp(actor.hitX, actor.hitY, 1)?.connectionId).toBe("home-1");
    expect(selections).toHaveLength(1);

    // 3. 빈 곳으로의 DOM 이동은 즉시 클릭 통과를 복원한다.
    runtime.handlePointerMove(20, 20, 1);
    expect(runtime.getPerfStats().admiral?.hovered).toBe(false);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    // 4. 호스트 외부 커서가 오버레이 밖으로 나가면(null) 통과가 복원되고, 이후 DOM 단독 경로의 mouseleave도 정상 동작한다.
    runtime.syncExternalPointer({ x: actor.hitX, y: actor.hitY });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    runtime.syncExternalPointer(null);
    expect(runtime.getPerfStats().admiral?.hovered).toBe(false);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    runtime.handlePointerMove(actor.hitX, actor.hitY, 2);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    runtime.handlePointerLeave();
    expect(runtime.getPerfStats().admiral?.hovered).toBe(false);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    runtime.dispose();
  });

  it.each(["mouse events", "external cursor"])("lets clicks through again when a badge disappears under a resting cursor (%s)", async (path) => {
    const container = document.body.appendChild(document.createElement("div"));
    const socket = createFakeCompanionEventsSocket();
    const approvals = (requests: unknown[]): Promise<void> => act(async () => {
      socket.push(`event: approval:state\ndata: ${JSON.stringify({ requests })}\n\n`);
    });
    const at = { x: 700, y: 100 };
    const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.matches(".companion-overlay-surface")) return new DOMRect(0, 0, 1440, 900);
      return this.matches(".companion-notice-badge") ? new DOMRect(690, 90, 20, 20) : new DOMRect(0, 0, 0, 0);
    });
    let passthrough = true;
    let mounted!: ReturnType<typeof mountCompanionOverlay>;
    try {
      await act(async () => {
        mounted = mountCompanionOverlay(container, {
          homeConnectionId: "home-1", workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
          visible: true, theme: "dark", locale: "en", talk: ADMIRAL_TALK_AWAY,
        }, {
          transport: {
            async request(_connectionId, route) {
              if (route === "/api/v1/settings/global") return Response.json({ experiments: { admiral: true } });
              return Response.json(route === "/api/v1/admiral/state" ? { star: { state: "idle" }, delegations: [] } : { commodores: [] });
            },
            async openEventsSocket() { return socket.socket; },
          },
          initialRoamDelayMs: 60_000,
          callbacks: { onPointerPassthroughChange: (next) => { passthrough = next; } },
        });
      });
      await approvals([{ id: "a", type: "commodore.description", status: "pending", createdAt: 1, payload: {} }]);
      const badge = container.querySelector(".companion-notice-badge")!;
      act(() => {
        if (path === "external cursor") mounted.syncExternalPointer(at);
        else for (const type of ["pointerover", "pointermove"]) badge.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: at.x, clientY: at.y }));
      });
      expect(passthrough).toBe(false);

      // Handled somewhere else; the cursor never moves.
      await approvals([]);
      expect(container.querySelector(".companion-notice-badge")).toBeNull();
      expect(passthrough).toBe(true);
    } finally {
      await act(async () => { mounted.unmount(); });
      rects.mockRestore();
      container.remove();
    }
  });

  it("never renders an empty words pill across planning deck transitions, preserves waiting sent text, and keeps AdmiralBerth visible when words are empty", async () => {
    const prevResizeObserver = globalThis.ResizeObserver;
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      } as unknown as typeof ResizeObserver;
    }
    const container = document.body.appendChild(document.createElement("div"));
    const socket = createFakeCompanionEventsSocket();
    const pushAdmiral = (payload: unknown): Promise<void> => act(async () => {
      socket.push(`event: admiral\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    const activePlan = {
      id: "plan-1",
      rev: 1,
      name: "항로 정비",
      aim: "항로 정비",
      ships: [],
      aside: [],
      moves: [],
      talk: [{ id: "l1", at: 1000, by: "person", text: "항로 정비" }],
    };
    const baseProps = {
      homeConnectionId: "home-1",
      workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
      visible: true,
      theme: "dark" as const,
      locale: "ko",
      talk: ADMIRAL_TALK_AWAY,
    };
    const talks: unknown[] = [];
    let runtimeHandle: Companion3dRuntimeHandle | null = null;
    let mounted!: ReturnType<typeof mountCompanionOverlay>;
    try {
      await act(async () => {
        mounted = mountCompanionOverlay(container, baseProps, {
          transport: {
            async request(_connectionId, route) {
              if (route === "/api/v1/settings/global") return Response.json({ experiments: { admiral: true } });
              return Response.json(route === "/api/v1/admiral/state" ? { star: { state: "idle" }, delegations: [], planning: activePlan } : { commodores: [] });
            },
            async openEventsSocket() { return socket.socket; },
          },
          initialRoamDelayMs: 60_000,
          onRuntimeReady: (runtime) => { runtimeHandle = runtime; },
          callbacks: { onTalk: (event) => { talks.push(event); } },
        });
      });
      // Give the overlay an anchor so AdmiralWords and AdmiralBerth can place themselves.
      await act(async () => {
        runtimeHandle!.syncAdmiral(makeAdmiral());
        await new Promise((r) => setTimeout(r, 40));
      });
      const wordsEl = () => container.querySelector('[data-testid="companion-admiral-words"]');
      const berthEl = () => container.querySelector('[data-testid="companion-admiral-berth"]');

      // 1) Empty sent / whitespace-only reply never renders an empty pill and does not hide AdmiralBerth.
      act(() => { mounted.update({ ...baseProps, talk: { ...ADMIRAL_TALK_AWAY, words: { phase: "sent", seen: false } } }); });
      expect(wordsEl()).toBeNull();
      expect(berthEl()?.textContent).toContain("항로 정비");

      act(() => { mounted.update({ ...baseProps, talk: { ...ADMIRAL_TALK_AWAY, words: { phase: "reply", seen: false } } }); });
      expect(wordsEl()).toBeNull();
      expect(berthEl()?.textContent).toContain("항로 정비");

      // 2) Path 1: waiting for a normal reply -> open planning deck -> fold deck keeps the sent text (no empty pill) and receives the reply.
      await pushAdmiral({ op: "transcript", entry: { seq: 1, kind: "message", text: "현재 함대 상태 알려줘" } });
      act(() => { mounted.update({ ...baseProps, talk: { ...ADMIRAL_TALK_AWAY, words: { phase: "sent", seen: false } } }); });
      expect(wordsEl()?.textContent).toContain("현재 함대 상태 알려줘");
      expect(berthEl()).toBeNull();

      // Open deck, then fold deck while still waiting.
      act(() => { mounted.update({ ...baseProps, onDeck: true, talk: { ...ADMIRAL_TALK_AWAY, form: "deck", words: { phase: "sent", seen: false } } }); });
      act(() => { mounted.update({ ...baseProps, onDeck: false, talk: { ...ADMIRAL_TALK_AWAY, form: "away", words: { phase: "sent", seen: false } } }); });
      await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
      expect(wordsEl()?.textContent).toContain("현재 함대 상태 알려줘");

      // Reply arrives and transitions cleanly.
      await pushAdmiral({ op: "transcript", entry: { seq: 2, kind: "text", turnId: "t1", text: "모두 정상 항해 중입니다." } });
      await pushAdmiral({ op: "transcript", entry: { seq: 3, kind: "result", turnId: "t1", outcome: "ok" } });
      expect(talks).toContainEqual({ type: "replied" });
      act(() => { mounted.update({ ...baseProps, talk: { ...ADMIRAL_TALK_AWAY, form: "away", words: { phase: "reply", seen: false } } }); });
      expect(wordsEl()?.textContent).toContain("모두 정상 항해 중입니다.");

      // Passed indicator and AdmiralBerth coexist.
      act(() => { mounted.update({ ...baseProps, talk: { ...ADMIRAL_TALK_AWAY, form: "away", words: { phase: "passed", seen: false } } }); });
      expect(wordsEl()?.getAttribute("data-phase")).toBe("passed");
      expect(berthEl()?.textContent).toContain("항로 정비");

      // Older server launch with no launched text does not replay previous reply as an empty pill.
      act(() => { mounted.update({ ...baseProps, onDeck: true, talk: { ...ADMIRAL_TALK_AWAY, form: "deck", words: null } }); });
      act(() => { mounted.update({ ...baseProps, onDeck: false, talk: { ...ADMIRAL_TALK_AWAY, form: "away", words: { phase: "reply", seen: false } } }); });
      expect(wordsEl()).toBeNull();
    } finally {
      await act(async () => { mounted.unmount(); });
      globalThis.ResizeObserver = prevResizeObserver;
      container.remove();
    }
  });

  it("keeps hover, click, chat anchor, drag, menu, and resize in OS DIP across non-default overlay zoom levels (120% and 83.3%)", async () => {
    const workArea: CompanionWorkArea = { x: 0, y: 30, width: 2560, height: 1284, scaleFactor: 2 };
    const passthroughLog: boolean[] = [];
    const selections: { readonly event: AdmiralTalkEvent; readonly anchor: CompanionChatRequest["anchor"] }[] = [];
    let runtimeHandle: Companion3dRuntimeHandle | null = null;
    const rafQueue: FrameRequestCallback[] = [];
    let rafNow = 0;

    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const origInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    const origDpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    let activeZoom = 1.2; // +1 zoom level (120%)
    const applyZoomViewport = (zoom: number): void => {
      activeZoom = zoom;
      Object.defineProperty(window, "innerWidth", { configurable: true, value: Math.round(workArea.width / zoom) });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: Math.round(workArea.height / zoom) });
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: workArea.scaleFactor * zoom });
    };

    const flushFrame = (dtMs = 16): void => {
      rafNow += dtMs;
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const cb of batch) cb(rafNow);
    };

    const dispatchPointer = (
      target: EventTarget,
      type: "pointermove" | "pointerdown" | "pointerup",
      clientX: number,
      clientY: number,
      pointerId = 1,
    ): MouseEvent => {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, button: 0, clientX, clientY,
        screenX: workArea.x + clientX * activeZoom, screenY: workArea.y + clientY * activeZoom,
      });
      Object.defineProperty(event, "pointerId", { value: pointerId });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    };

    // A second display to the left, so its coordinates are negative.
    const leftArea: CompanionWorkArea = { x: -1920, y: 30, width: 1920, height: 1050, scaleFactor: 1 };
    const displaysAt = (activeId: number) => [
      { id: 1, label: "Main", active: activeId === 1, bounds: { x: 0, y: 0, width: 2560, height: 1440 } },
      { id: 2, label: "Left", active: activeId === 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } },
    ];
    const drops: { readonly position: CompanionSavedPosition; readonly anchor: CompanionChatRequest["anchor"] }[] = [];

    const container = document.createElement("div");
    document.body.appendChild(container);

    try {
      applyZoomViewport(1.2);
      window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      }) as typeof window.requestAnimationFrame;
      window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;

      const transport: CompanionHostTransport = {
        async request() {
          return new Response(JSON.stringify({ commodores: [], order: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
        async openEventsSocket() {
          return createFakeCompanionEventsSocket().socket;
        },
      };

      let mounted!: ReturnType<typeof mountCompanionOverlay>;
      await act(async () => {
        mounted = mountCompanionOverlay(
          container,
          {
            homeConnectionId: null,
            workArea,
            visible: true,
            theme: "dark",
            locale: "ko",
            talk: ADMIRAL_TALK_AWAY,
          },
          {
            transport,
            initialRoamDelayMs: 60_000,
            onRuntimeReady(rt) {
              runtimeHandle = rt;
            },
            callbacks: {
              onPointerPassthroughChange(passthrough) {
                passthroughLog.push(passthrough);
              },
              onTalk(event, { anchor }) {
                selections.push({ event, anchor });
              },
              onPositionChange(position, anchor) {
                drops.push({ position, anchor });
              },
              async onDragToDisplay(displayId) {
                act(() => mounted.update({ workArea: leftArea, displays: displaysAt(displayId) }));
              },
            },
          },
        );
      });

      const canvas = container.querySelector<HTMLElement>(".companion-overlay-surface");
      const drawing = container.querySelector("canvas")!;
      expect(canvas).not.toBeNull();
      expect(runtimeHandle).not.toBeNull();

      // Canvas CSS box shrinks/expands inversely with Chromium page zoom while filling 100% of the overlay DIP window.
      vi.spyOn(canvas!, "getBoundingClientRect").mockImplementation(() => {
        const width = workArea.width / activeZoom;
        const height = workArea.height / activeZoom;
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: width,
          bottom: height,
          width,
          height,
          toJSON: () => ({}),
        } as DOMRect;
      });

      runtimeHandle!.syncAdmiral(makeAdmiral());
      flushFrame(16);
      const initialActor = runtimeHandle!.getPerfStats().admiral!;
      // Only the Admiral's surroundings are drawn, at the display's full resolution.
      const drawn = [drawing.width, drawing.height];
      expect(drawn[0]).toBe(Math.round(45 * 2.6 * 2));
      expect(drawn[1]).toBeLessThan(400);

      // 1) +1 zoom (120%): external DIP pointer enters hover (passthrough=false), then DOM pointermove
      //    at the SAME physical point expressed in zoomed CSS (~hit/1.2) must NOT flip passthrough false -> true.
      passthroughLog.length = 0;
      act(() => {
        mounted.syncExternalPointer({ x: initialActor.hitX, y: initialActor.hitY });
      });
      expect(runtimeHandle!.getPerfStats().admiral?.hovered).toBe(true);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);

      const css120X = initialActor.hitX / 1.2;
      const css120Y = initialActor.hitY / 1.2;
      dispatchPointer(window, "pointermove", css120X, css120Y, 1);
      expect(runtimeHandle!.getPerfStats().admiral?.hovered).toBe(true);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);
      expect(passthroughLog).toEqual([false]);

      // Left-click (pointerdown + pointerup) at 120% CSS coordinates selects the commodore with an OS DIP anchor.
      dispatchPointer(canvas!, "pointerdown", css120X, css120Y, 1);
      dispatchPointer(window, "pointerup", css120X, css120Y, 1);
      expect(selections).toHaveLength(1);
      expect(selections[0]!.event).toEqual({ type: "press" });
      expect(Math.abs(selections[0]!.anchor.x - initialActor.hitX)).toBeLessThanOrEqual(2);
      expect(Math.abs(selections[0]!.anchor.y - initialActor.hitY)).toBeLessThanOrEqual(2);

      // Moving to empty space in 120% CSS restores click-through.
      dispatchPointer(window, "pointermove", 24 / 1.2, 24 / 1.2, 1);
      expect(runtimeHandle!.getPerfStats().admiral?.hovered).toBe(false);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(true);

      // 2) Drag equivalence at 120% zoom: dragging by (+120, -60) OS DIP moves the actor by (+120, -60) DIP without opening chat.
      runtimeHandle!.setSelected(false);
      const beforeDrag = runtimeHandle!.getPerfStats().admiral!;
      const dragDeltaX = 120;
      const dragDeltaY = -60;
      dispatchPointer(canvas!, "pointerdown", beforeDrag.hitX / 1.2, beforeDrag.hitY / 1.2, 2);
      dispatchPointer(window, "pointermove", (beforeDrag.hitX + dragDeltaX) / 1.2, (beforeDrag.hitY + dragDeltaY) / 1.2, 2);
      flushFrame(16);
      expect(runtimeHandle!.getPerfStats().admiral?.dragging).toBe(true);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);
      dispatchPointer(window, "pointerup", (beforeDrag.hitX + dragDeltaX) / 1.2, (beforeDrag.hitY + dragDeltaY) / 1.2, 2);
      flushFrame(16);
      const afterDrag = runtimeHandle!.getPerfStats().admiral!;
      expect(selections).toHaveLength(1);
      expect(Math.abs((afterDrag.x - beforeDrag.x) - dragDeltaX)).toBeLessThanOrEqual(4);
      expect(Math.abs((afterDrag.y - beforeDrag.y) - dragDeltaY)).toBeLessThanOrEqual(4);

      // Right-click at 120% CSS opens the Admiral's menu instead of missing.
      act(() => {
        canvas!.dispatchEvent(new MouseEvent("contextmenu", {
          bubbles: true, cancelable: true, button: 2, clientX: afterDrag.hitX / 1.2, clientY: afterDrag.hitY / 1.2,
        }));
      });
      expect(container.querySelector("[data-companion-context-menu]")).not.toBeNull();
      act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
      expect(container.querySelector("[data-companion-context-menu]")).toBeNull();
      runtimeHandle!.stopRoamNow();
      flushFrame(16);

      // 3) -1 zoom (83.3%) + window resize must NOT overwrite OS DIP workArea / canvas pixel buffer with CSS innerWidth/innerHeight.
      applyZoomViewport(1 / 1.2);
      window.dispatchEvent(new Event("resize"));
      flushFrame(16);
      expect([drawing.width, drawing.height]).toEqual(drawn);

      const actorAtMinusOne = runtimeHandle!.getPerfStats().admiral!;
      act(() => {
        mounted.syncExternalPointer({ x: actorAtMinusOne.hitX, y: actorAtMinusOne.hitY });
      });
      expect(runtimeHandle!.getPerfStats().admiral?.hovered).toBe(true);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);

      const css83X = actorAtMinusOne.hitX * 1.2;
      const css83Y = actorAtMinusOne.hitY * 1.2;
      dispatchPointer(window, "pointermove", css83X, css83Y, 3);
      expect(runtimeHandle!.getPerfStats().admiral?.hovered).toBe(true);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);

      dispatchPointer(canvas!, "pointerdown", css83X, css83Y, 3);
      dispatchPointer(window, "pointerup", css83X, css83Y, 3);
      expect(selections).toHaveLength(2);
      expect(Math.abs(selections[1]!.anchor.x - actorAtMinusOne.hitX)).toBeLessThanOrEqual(2);
      expect(Math.abs(selections[1]!.anchor.y - actorAtMinusOne.hitY)).toBeLessThanOrEqual(2);

      // Empty space at -1 zoom restores click-through.
      dispatchPointer(window, "pointermove", 24 * 1.2, 24 * 1.2, 3);
      expect(runtimeHandle!.getPerfStats().admiral?.hovered).toBe(false);
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(true);

      // 4) With no display beside it the Admiral stops at the edge; with one, the drag carries it across and it stays where it is let go.
      const toCss = (value: number): number => value * 1.2;
      const dragTo = async (screenX: number): Promise<void> => {
        dispatchPointer(window, "pointermove", toCss(screenX), toCss(600), 4);
        await act(async () => {});
        for (let i = 0; i < 4; i += 1) flushFrame(16);
      };
      const grab = (): void => {
        const at = runtimeHandle!.getPerfStats().admiral!;
        dispatchPointer(canvas!, "pointerdown", toCss(at.hitX), toCss(at.hitY), 4);
      };
      grab();
      await dragTo(-300);
      expect(runtimeHandle!.getPerfStats().admiral!.x).toBeGreaterThan(0);
      dispatchPointer(window, "pointerup", toCss(-300), toCss(600), 4);
      flushFrame(16);
      expect(drops.at(-1)!.position.xRatio).toBeGreaterThan(0);

      act(() => mounted.update({ displays: displaysAt(1) }));
      grab();
      await dragTo(-300);
      const carried = runtimeHandle!.getPerfStats().admiral!;
      expect(carried.dragging).toBe(true);
      expect(Math.abs(carried.x - (leftArea.width - 300))).toBeLessThanOrEqual(30);
      dispatchPointer(window, "pointerup", toCss(-300), toCss(600), 4);
      flushFrame(16);
      expect(drops.at(-1)!.position.xRatio).toBeCloseTo((leftArea.width - 300) / leftArea.width, 1);
      expect(Math.abs(drops.at(-1)!.anchor.x - (leftArea.width - 300))).toBeLessThanOrEqual(30);

      await act(async () => {
        mounted.unmount();
      });
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      if (origInnerWidth) Object.defineProperty(window, "innerWidth", origInnerWidth);
      if (origInnerHeight) Object.defineProperty(window, "innerHeight", origInnerHeight);
      if (origDpr) Object.defineProperty(window, "devicePixelRatio", origDpr);
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
      container.remove();
    }
  });

  it("prewarms shaders while hidden, plays a 12fps still-idle sheet without wakeups while preserving 60fps smoothMotion, and detects covered keepOut", async () => {
    const clock = createFakeClock();
    const loopSecs: number[] = [];
    let prewarmCalls = 0;
    let sheetMounted = false;
    let sheetDisposed = 0;
    let sheetSteps = 0;
    const adapter: CompanionSceneRendererAdapter = {
      resize() {},
      prewarmAsync() {
        prewarmCalls += 1;
        return Promise.resolve(true);
      },
      render(pose, ctx) {
        if (pose) loopSecs.push(ctx.loopSec ?? 0);
        return {
          info: { calls: pose ? 1 : 0, triangles: pose ? 12 : 0, geometries: 1, textures: 0, programs: 1 },
          projection: pose ? { hitX: pose.hitX, hitY: pose.hitY, hitRadius: pose.hitRadius } : null,
        };
      },
      stillSheet: {
        begin() {
          sheetSteps = 0;
          return {
            step() {
              sheetSteps += 1;
              return sheetSteps >= 2;
            },
            mount() {
              sheetMounted = true;
              return true;
            },
            dispose() {
              sheetMounted = false;
              sheetDisposed += 1;
            },
          };
        },
      },
      dispose() {},
    };

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1.5 },
      visible: false,
      behaviorPreferences: { actorSize: "auto", motionMode: "still", hideOnFullScreen: true, stillOnBattery: false, smoothMotion: false },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
    });

    // 16번: 콘솔이 열려 숨어 있는 동안에도 셰이더 예열은 시작하되 프레임은 그리지 않는다.
    runtime.syncAdmiral(makeAdmiral());
    await Promise.resolve();
    expect(prewarmCalls).toBe(1);
    expect(runtime.getPerfStats().compileAsyncDone).toBe(true);
    expect(runtime.getPerfStats().framesRendered).toBe(0);

    // 9번: 「가만히」 순수 유휴는 12fps를 유지하고 안정화 뒤 12fps 시트를 올려 rAF·타이머를 멈춘다.
    runtime.setVisible(true);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_IDLE_TARGET_FPS);
    expect(loopSecs.at(-1)).toBe(COMPANION_STILL_LOOP_SEC);
    for (let i = 0; i < 25 && !sheetMounted; i += 1) {
      if (clock.pendingRafCount() === 0) clock.advanceTimers(COMPANION_IDLE_FRAME_INTERVAL_MS);
      clock.flushRaf(16);
    }
    expect(sheetMounted).toBe(true);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_IDLE_TARGET_FPS);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(clock.pendingRafCount()).toBe(0);
    expect(clock.pendingTimerCount()).toBe(0);

    // 「부드럽게 움직이기」를 켜면 즉시 시트를 걷고 예외 없이 60fps로 복귀한다.
    runtime.setBehaviorPreferences({ actorSize: "auto", motionMode: "still", hideOnFullScreen: true, stillOnBattery: false, smoothMotion: true });
    clock.flushRaf(16);
    expect(sheetMounted).toBe(false);
    expect(sheetDisposed).toBe(1);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_ACTIVE_TARGET_FPS);
    expect(loopSecs.at(-1)).toBe(0);
    runtime.dispose();

    // 6번: 보통 크기 콘솔은 비켜 설 빈자리가 있고, 최대화 콘솔은 빈자리가 없다.
    const bounds = computeSafeRoamBounds(1600, 1200, "auto");
    expect(hasClearKeepOutPosition(bounds, [{ left: 300, top: 200, right: 1200, bottom: 900, firm: true }], { x: 800, y: 600 })).toBe(true);
    expect(hasClearKeepOutPosition(bounds, [{ left: -8, top: -8, right: 1608, bottom: 1208, firm: true }], { x: 800, y: 600 })).toBe(false);
  });
});
