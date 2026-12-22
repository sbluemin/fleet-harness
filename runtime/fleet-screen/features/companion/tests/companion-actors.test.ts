// @vitest-environment jsdom
import { act } from "react";
import { Scene, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";

const webglResizeCalls: Array<{ readonly width: number; readonly height: number; readonly dpr: number; readonly updateStyle: boolean | undefined }> = [];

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
    setSize(width: number, height: number, updateStyle?: boolean) {
      this.canvas.width = Math.floor(width * this.pixelRatio);
      this.canvas.height = Math.floor(height * this.pixelRatio);
      webglResizeCalls.push({ width, height, dpr: this.pixelRatio, updateStyle });
    }
    render() {}
    dispose() {}
  }
  return {
    ...actual,
    WebGLRenderer: StubWebGLRenderer,
  };
});

import {
  THE_WORLD_CHANNEL,
  THE_WORLD_STATE_PATH,
  THE_WORLD_STATE_VERSION,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  AVATARS_API_PATH,
  commodoreAvatarKey,
  DEFAULT_AVATAR_FUZZ,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  COMMODORE_ROUTES,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  EMPTY_RUN_TOTALS,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { OBJECTIVE_CHANNEL, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { APPROVAL_CHANNEL, APPROVAL_LIST_ROUTE } from "@fleet-console/protocol/foundation/approval/contract";
import { encodeConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";
import type { SocketLike } from "../../../slots/index.js";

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

import { createChoreographyDirector } from "../../the-world/client/engine/choreography-director.js";
import { buildWorldActorRigSignature } from "../../the-world/shared/world-actor-identity.js";
import type { WorldActorSpec } from "../../the-world/shared/world-types.js";
import {
  buildCompanionActorKey,
  COMPANION_ADMIRAL_ACTOR_ID,
  COMPANION_ACTIVE_TARGET_FPS,
  COMPANION_DRAG_THRESHOLD_PX,
  COMPANION_EDGE_SNAP_THRESHOLD_PX,
  COMPANION_IDLE_FRAME_INTERVAL_MS,
  COMPANION_IDLE_TARGET_FPS,
  createCompanion3dRuntime,
  createCompanionCommodoreSource,
  createCompanionRoamSimulation,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  getCompanionT,
  mountCompanionOverlay,
  pickCompanionHitTarget,
  resolveCompanionActorScale,
  resolveCompanionActorSizePx,
  type Companion3dRuntimeHandle,
  type CompanionActorPoseState,
  type CompanionActorPositionChange,
  type CompanionActorProjection,
  type CompanionActorSelection,
  type CompanionActorSpec,
  type CompanionHostTransport,
  type CompanionOverlayMarker,
  type CompanionSceneRendererAdapter,
  type CompanionWorkArea,
} from "../client/index.js";
import {
  COMPANION_CALM_FRAME_INTERVAL_MS,
  COMPANION_CALM_TARGET_FPS,
} from "../client/companion-3d-runtime.js";
import { createCompanionAdmiralSource } from "../client/companion-admiral-source.js";
import { computeSubmenuPosition } from "../client/companion-overlay-stage.js";

type TestCommodore = CompanionActorSpec & { readonly role: "commodore" };

function makeActorSpec(overrides: Partial<TestCommodore> = {}): TestCommodore {
  const commodoreId = overrides.commodoreId ?? "cmd-alpha";
  return {
    id: overrides.id ?? `commodore:${commodoreId}`,
    role: overrides.role ?? "commodore",
    connectionId: overrides.connectionId ?? "home-conn",
    commodoreId,
    name: overrides.name ?? "보리",
    baseId: overrides.baseId ?? 17,
    shape: overrides.shape ?? "egg",
    tone: overrides.tone ?? "crimson",
    quaker: overrides.quaker === undefined ? "bori" : overrides.quaker,
    hat: overrides.hat === undefined ? null : overrides.hat,
    state: overrides.state ?? "idle",
    activity: overrides.activity === undefined ? null : overrides.activity,
    workStep: overrides.workStep === undefined ? null : overrides.workStep,
    needsAttention: overrides.needsAttention ?? false,
    askCount: overrides.askCount ?? 0,
    ...(overrides.approvalCount !== undefined ? { approvalCount: overrides.approvalCount } : {}),
    ...(overrides.hasObjectiveAttention !== undefined ? { hasObjectiveAttention: overrides.hasObjectiveAttention } : {}),
    ...(overrides.hasErrorState !== undefined ? { hasErrorState: overrides.hasErrorState } : {}),
    ...(overrides.weatherMode !== undefined ? { weatherMode: overrides.weatherMode } : {}),
    ...(overrides.connectionKind !== undefined ? { connectionKind: overrides.connectionKind } : {}),
    ...(overrides.connectionLabel !== undefined ? { connectionLabel: overrides.connectionLabel } : {}),
    ...(overrides.lastCommandReaction !== undefined ? { lastCommandReaction: overrides.lastCommandReaction } : {}),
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

function createMockRendererAdapter(): {
  readonly adapter: CompanionSceneRendererAdapter;
  readonly renderCalls: number[];
  readonly renderedFuzzes: number[];
  readonly rigTimes: number[];
  readonly renderedPoses: Array<readonly CompanionActorPoseState[]>;
  readonly disposeSpy: ReturnType<typeof vi.fn>;
} {
  const renderCalls: number[] = [];
  const renderedFuzzes: number[] = [];
  const rigTimes: number[] = [];
  const renderedPoses: Array<readonly CompanionActorPoseState[]> = [];
  const disposeSpy = vi.fn();
  const adapter: CompanionSceneRendererAdapter = {
    resize: vi.fn(),
    render(poses, context) {
      renderCalls.push(poses.length);
      renderedFuzzes.push(context.fuzz);
      rigTimes.push(context.elapsedSec);
      renderedPoses.push(poses);
      const projections = new Map<string, CompanionActorProjection>();
      for (const pose of poses) {
        projections.set(pose.spec.commodoreId, {
          hitX: pose.hitX,
          hitY: pose.hitY,
          hitRadius: pose.hitRadius,
        });
      }
      return {
        info: {
          calls: poses.length,
          triangles: poses.length * 12,
          geometries: poses.length,
          textures: 0,
          programs: 1,
        },
        projections,
      };
    },
    dispose: disposeSpy,
  };
  return { adapter, renderCalls, renderedFuzzes, renderedPoses, rigTimes, disposeSpy };
}

describe("desktop companion 3D actors", () => {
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

  it("keeps roaming actors within workArea bounds across movement and display shrink", () => {
    let seed = 0.23;
    const deterministicRandom = (): number => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };

    const initialArea: CompanionWorkArea = {
      x: 0,
      y: 0,
      width: 1440,
      height: 900,
      scaleFactor: 2,
    };
    const sim = createCompanionRoamSimulation(initialArea, {
      walkSpeedPxPerSec: 120,
      random: deterministicRandom,
    });

    sim.syncActors([
      makeActorSpec({ commodoreId: "cmd-1", name: "토리", baseId: 16, quaker: "tori", tone: "moss" }),
      makeActorSpec({ commodoreId: "cmd-2", name: "보리", baseId: 17, quaker: "bori", tone: "crimson" }),
    ]);

    expect(sim.startRoamCycle()).toBe(true);
    expect(sim.getMovingCount()).toBe(2);

    const bounds = sim.getSafeBounds();
    for (let i = 0; i < 40; i += 1) {
      sim.step(0.05);
      for (const pose of sim.getActorPoses()) {
        expect(pose.x).toBeGreaterThanOrEqual(bounds.minX);
        expect(pose.x).toBeLessThanOrEqual(bounds.maxX);
        expect(pose.y).toBeGreaterThanOrEqual(bounds.minY);
        expect(pose.y).toBeLessThanOrEqual(bounds.maxY);
      }
    }

    // 작업 영역 축소 시 모든 사령관이 새 안전 경계 안으로 즉시 클램핑된다.
    expect(sim.setWorkArea({ x: 0, y: 0, width: 640, height: 480, scaleFactor: 1 })).toBe(true);
    const shrunk = sim.getSafeBounds();
    for (const pose of sim.getActorPoses()) {
      expect(pose.x).toBeGreaterThanOrEqual(shrunk.minX);
      expect(pose.x).toBeLessThanOrEqual(shrunk.maxX);
      expect(pose.y).toBeGreaterThanOrEqual(shrunk.minY);
      expect(pose.y).toBeLessThanOrEqual(shrunk.maxY);
    }

    // 선형 1/2.5 크기(900p: 99→40px, 1080p: 112→45px, 480p: 76→30px) 및 3D 리그 하한 클램프 검증.
    expect(resolveCompanionActorSizePx(1440, 900)).toBe(40);
    expect(resolveCompanionActorSizePx(1920, 1080)).toBe(45);
    expect(resolveCompanionActorSizePx(640, 480)).toBe(30);
    expect(bounds.hitRadiusPx).toBeGreaterThanOrEqual(22);

    // 이전 하한 0.32에 걸리지 않고 실제 3D 리그 배율도 정확히 1/2.5 범위로 내려간다.
    expect(resolveCompanionActorScale(1440, 900)).toBeCloseTo(0.246, 2);
    expect(resolveCompanionActorScale(1920, 1080)).toBeCloseTo(0.231, 2);
    expect(resolveCompanionActorScale(2560, 1440)).toBeCloseTo(0.173, 2);
    expect(resolveCompanionActorScale(3840, 2160)).toBeCloseTo(0.32 / 2.5, 6);
    expect(resolveCompanionActorScale(640, 320)).toBeCloseTo(0.88 / 2.5, 6);
  });

  it("loads real commodores and avatars from the home relay and applies live SSE updates", async () => {
    const encoder = new TextEncoder();
    const sseControllers: Array<{
      readonly push: (chunk: string) => void;
      readonly close: () => void;
    }> = [];

    const createSseResponse = (): Response => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sseControllers.push({
            push: (chunk: string) => controller.enqueue(encoder.encode(chunk)),
            close: () => {
              try {
                controller.close();
              } catch {
                // 이미 취소·종료된 스트림 정리 시 예외를 무시한다.
              }
            },
          });
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    };

    const summary: ConsoleCommodoreSummary = {
      commodoreId: "comm-real-1",
      alias: "보리 사령관",
      label: "Bori",
      theaters: [{ theaterId: "th-1", label: "fleet-harness", status: "available" }],
      active: true,
      run: {
        phase: "idle",
        totals: { ...EMPTY_RUN_TOTALS, session: 1 },
      },
    };

    const requestMock = vi.fn(async (connectionId: string, contractPath: string): Promise<Response> => {
      if (connectionId !== "home-1") {
        return new Response("unknown connection", { status: 404 });
      }
      if (contractPath === COMMODORE_ROUTES.list) {
        return new Response(JSON.stringify({ commodores: [summary], order: [summary.commodoreId] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (contractPath === AVATARS_API_PATH) {
        return new Response(
          JSON.stringify({
            avatars: {
              [commodoreAvatarKey("comm-real-1")]: { base: 17, tone: null, origin: 3 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (contractPath === "/api/v1/objectives/events") {
        return createSseResponse();
      }
      return new Response("not found", { status: 404 });
    });

    const transport: CompanionHostTransport = {
      request: requestMock as CompanionHostTransport["request"],
      openEventsSocket: vi.fn(async () => {
        const fake = createFakeCompanionEventsSocket();
        sseControllers.push({ push: fake.push, close: fake.close });
        return fake.socket;
      }),
    };

    const updates: Array<readonly CompanionActorSpec[]> = [];
    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      transport,
      locale: "ko",
      onActorsChanged(actors) {
        updates.push(actors);
      },
    });

    await vi.waitFor(() => {
      const current = source.getActors();
      expect(current).toHaveLength(1);
      expect(current[0]?.baseId).toBe(17);
      expect(current[0]?.quaker).toBe("bori");
    });

    expect(source.getActors()[0]?.name).toBe("보리 사령관");
    expect(source.getActors()[0]?.state).toBe("idle");
    expect(getCompanionT("ko")("companion.overlay.canvasAria")).toBe("Fleet 데스크톱 컴패니언 3D 오버레이");
    expect(getCompanionT("en")("companion.overlay.canvasAria")).toBe("Fleet Desktop Companion 3D Overlay");

    // SSE run 이벤트에서 step이 비어 있으면 delegate로 오표기하지 않고 running + activity(null)로 반영된다.
    await vi.waitFor(() => {
      expect(sseControllers).toHaveLength(1);
    });
    sseControllers[0]!.push(
      `event: ${COMMODORE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "run",
          commodoreId: "comm-real-1",
          theaterIds: ["th-1"],
          run: {
            phase: "turn",
            totals: { ...EMPTY_RUN_TOTALS, session: 2, actions: 0 },
          },
        })}\n\n`,
    );

    await vi.waitFor(() => {
      expect(source.getActors()[0]?.state).toBe("running");
      expect(source.getActors()[0]?.activity).toBeNull();
    });

    // SSE run 이벤트 수신 시 즉시 running + activity(edit)로 반영된다.
    sseControllers[0]!.push(
      `event: ${COMMODORE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "run",
          commodoreId: "comm-real-1",
          theaterIds: ["th-1"],
          run: {
            phase: "turn",
            step: "edit",
            totals: { ...EMPTY_RUN_TOTALS, session: 2, actions: 1 },
          },
        })}\n\n`,
    );

    await vi.waitFor(() => {
      expect(source.getActors()[0]?.state).toBe("running");
      expect(source.getActors()[0]?.activity).toBe("edit");
    });

    // SSE asks 상태 변경 시 needsAttention + decision 상태로 전환된다.
    sseControllers[0]!.push(
      `event: ${COMMODORE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "state",
          commodoreId: "comm-real-1",
          theaterIds: ["th-1"],
          change: "asks",
          state: {
            description: { text: "", rev: 0, updatedAt: 0 },
            asks: [{ id: "ask-1", at: 1, reason: "confirm", objectiveId: null, questions: [] }],
          },
        })}\n\n`,
    );

    await vi.waitFor(() => {
      expect(source.getActors()[0]?.state).toBe("decision");
      expect(source.getActors()[0]?.needsAttention).toBe(true);
    });

    // 숨김(setVisible(false)) 중 SSE가 종료돼도 재연결하지 않고, 다시 표시(setVisible(true))하면 새 SSE 구독을 재개한다.
    source.setVisible(false);
    sseControllers[0]!.close();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sseControllers).toHaveLength(1);

    source.setVisible(true);
    await vi.waitFor(() => {
      expect(sseControllers).toHaveLength(2);
    });
    sseControllers[1]!.push(
      `event: ${COMMODORE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "state",
          commodoreId: "comm-real-1",
          theaterIds: ["th-1"],
          change: "asks",
          state: {
            description: { text: "", rev: 0, updatedAt: 0 },
            asks: [],
          },
        })}\n\n`,
    );
    await vi.waitFor(() => {
      expect(source.getActors()[0]?.needsAttention).toBe(false);
    });

    // homeConnectionId가 null이면 가짜 캐릭터 없이 빈 목록으로 비운다.
    source.setHomeConnectionId(null);
    expect(source.getActors()).toHaveLength(0);
    expect(updates.length).toBeGreaterThanOrEqual(4);

    sseControllers[1]!.close();
    source.dispose();
  });

  it("projects active work and calls for review only after a live handoff to the person", async () => {
    const encoder = new TextEncoder();
    const sse: { push: ((chunk: string) => void) | null; close: (() => void) | null } = {
      push: null,
      close: null,
    };

    const summary: ConsoleCommodoreSummary = {
      commodoreId: "comm-obj-1",
      alias: "도리",
      label: "Dori",
      theaters: [{ theaterId: "th-1", label: "fleet-harness", status: "available" }],
      active: true,
      run: {
        phase: "idle",
        totals: { ...EMPTY_RUN_TOTALS, session: 1 },
      },
    };

    const makeObjective = (overrides: Partial<Objective> = {}): Objective => ({
      id: "obj-1",
      commodoreId: "comm-obj-1",
      theaterId: "th-1",
      title: "Track B",
      createdAt: 1_700_000_000_000,
      commander: { sessionName: "cmd-1", started: true },
      note: "",
      attachments: [],
      results: [],
      planning: true,
      criteriaOpen: false,
      stoppedAt: null,
      dueDate: null,
      today: false,
      addedBy: null,
      requestSource: null,
      done: null,
      awaitingHandoff: false,
      awaitingReview: false,
      handoff: null,
      extensions: [],
      extensionActive: false,
      criteria: [],
      criteriaProposals: [],
      members: [],
      missions: [],
      followups: [],
      followupBatches: [],
      followupHistory: null,
      origin: null,
      consultations: [],
      decisions: [],
      personHolds: [],
      commenced: true,
      removed: null,
      merged: [],
      ...overrides,
    });

    const transport: CompanionHostTransport = {
      request: vi.fn(async (_connectionId: string, contractPath: string): Promise<Response> => {
        if (contractPath === COMMODORE_ROUTES.list) {
          return new Response(JSON.stringify({ commodores: [summary], order: [summary.commodoreId] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/objectives/state") {
          return new Response(JSON.stringify({ objectives: [makeObjective()], launch: { available: true } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }) as CompanionHostTransport["request"],
      openEventsSocket: vi.fn(async () => {
        const fake = createFakeCompanionEventsSocket();
        sse.push = fake.push;
        sse.close = fake.close;
        return fake.socket;
      }),
    };

    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      transport,
      locale: "ko",
    });

    // Hydrated active planning objective projects running + think workStep even when commodore run is idle.
    await vi.waitFor(() => {
      const actor = source.getActors()[0];
      expect(actor?.state).toBe("running");
      expect(actor?.workStep).toBe("think");
      expect(actor?.needsAttention).toBe(false);
    });

    await vi.waitFor(() => {
      expect(sse.push).not.toBeNull();
    });
    const sendReview = (personHolds: Objective["personHolds"]) => sse.push!(
      `event: ${OBJECTIVE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "update",
          objectiveId: "obj-1",
          commodoreId: "comm-obj-1",
          objective: makeObjective({ planning: false, awaitingReview: true, personHolds }),
        })}\n\n`,
    );
    sendReview([]);
    await vi.waitFor(() => {
      expect(source.getActors()[0]).toMatchObject({ state: "idle", needsAttention: false });
      expect(source.getWaitingActions("home-1", summary.commodoreId)).toHaveLength(0);
    });

    sendReview([{
      target: "review", reason: "Choose a direction", at: 1_700_000_010_000,
      by: { kind: "commodore", commodoreId: summary.commodoreId }, requestId: null, settled: null,
    }]);
    await vi.waitFor(() => {
      expect(source.getActors()[0]).toMatchObject({ state: "decision", needsAttention: true });
      expect(source.getWaitingActions("home-1", summary.commodoreId)).toMatchObject([{ mode: "objectives", id: "obj-1" }]);
    });

    // Removing the objective returns the idle commodore back to idle state.
    sse.push!(
      `event: ${OBJECTIVE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "remove",
          objectiveId: "obj-1",
          commodoreId: "comm-obj-1",
        })}\n\n`,
    );
    await vi.waitFor(() => {
      const actor = source.getActors()[0];
      expect(actor?.state).toBe("idle");
      expect(actor?.needsAttention).toBe(false);
    });

    sse.close?.();
    source.dispose();
  });

  it("toggles pointer passthrough only on hit transitions and emits local DIP selection anchor", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const passthroughLog: boolean[] = [];
    const selections: CompanionActorSelection[] = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 100, y: 40, width: 1280, height: 720, scaleFactor: 2 },
      visible: true,
      initialRoamDelayMs: 5_000,
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      callbacks: {
        onPointerPassthroughChange: (passthrough) => passthroughLog.push(passthrough),
        onSelectCommodore: (selection) => selections.push(selection),
      },
    });

    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-hit", name: "도리", baseId: 18, quaker: "dori", tone: "cerulean" })]);
    clock.flushRaf(16);

    const perf = runtime.getPerfStats();
    expect(perf.actorCount).toBe(1);
    const actor = perf.actors[0]!;

    // 빈 영역 이동은 기본 passthrough=true를 유지하며 중복 호출하지 않는다.
    expect(runtime.handlePointerMove(10, 10)).toBeNull();
    expect(passthroughLog).toEqual([]);

    // 캐릭터 영역 진입 시 1회만 passthrough=false 전달.
    expect(runtime.handlePointerMove(actor.hitX, actor.hitY)).toBe("cmd-hit");
    expect(runtime.handlePointerMove(actor.hitX + 2, actor.hitY)).toBe("cmd-hit");
    expect(passthroughLog).toEqual([false]);

    // 캐릭터 클릭 시 사령관 ID·로컬 DIP 앵커·라벨을 전달한다.
    const clicked = runtime.handlePointerClick(actor.hitX, actor.hitY);
    expect(clicked).not.toBeNull();
    expect(selections).toHaveLength(1);
    expect(selections[0]?.commodoreId).toBe("cmd-hit");
    expect(selections[0]?.displayLabel).toBe("도리");
    expect(Math.abs(selections[0]!.anchor.x - actor.hitX)).toBeLessThanOrEqual(1);
    expect(Math.abs(selections[0]!.anchor.y - actor.hitY)).toBeLessThanOrEqual(1);
    expect(selections[0]!.anchor.x).toBeGreaterThanOrEqual(0);
    expect(selections[0]!.anchor.x).toBeLessThanOrEqual(1280);
    expect(selections[0]!.anchor.y).toBeGreaterThanOrEqual(0);
    expect(selections[0]!.anchor.y).toBeLessThanOrEqual(720);

    // 빈 영역 이탈 시 1회만 passthrough=true 복원.
    expect(runtime.handlePointerMove(12, 12)).toBeNull();
    expect(passthroughLog).toEqual([false, true]);

    runtime.dispose();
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

    const spec = makeActorSpec({ commodoreId: "cmd-power" });
    runtime.syncActors([spec]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");
    expect(runtime.getPerfStats().idleThrottled).toBe(true);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_IDLE_TARGET_FPS);
    const { x, y } = runtime.getPerfStats().actors[0]!;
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
      expect(runtime.getPerfStats().actors[0]).toMatchObject({ x, y, moving: false });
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
    const actorBeforeHover = idlePerf.actors[0]!;
    runtime.handlePointerMove(actorBeforeHover.hitX, actorBeforeHover.hitY);
    expect(clock.pendingRafCount()).toBe(1);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().idleThrottled).toBe(false);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_ACTIVE_TARGET_FPS);
    const framesAtHover = runtime.getPerfStats().framesRendered;
    clock.flushRaf(16);
    expect(runtime.getPerfStats().framesRendered).toBe(framesAtHover + 1);

    // 158Hz(6.33ms/틱) 고주사율 환경에서도 활성 렌더는 60fps 상한 게이트 이하로 제한된다.
    const framesBeforeHighHz = runtime.getPerfStats().framesRendered;
    const ticksBeforeHighHz = runtime.getPerfStats().rafTicks;
    for (let i = 0; i < 48; i += 1) {
      expect(clock.flushRaf(6.33)).toBe(1); // ~304ms 경과
    }
    const highHzFrames = runtime.getPerfStats().framesRendered - framesBeforeHighHz;
    const highHzTicks = runtime.getPerfStats().rafTicks - ticksBeforeHighHz;
    expect(highHzTicks).toBe(48);
    expect(highHzFrames).toBeGreaterThanOrEqual(14);
    expect(highHzFrames).toBeLessThanOrEqual(19); // ~304ms에서 60fps 상한(<= 19프레임)

    runtime.handlePointerMove(10, 10);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().idleThrottled).toBe(true);
    expect(clock.pendingRafCount()).toBe(0);
    // 앞서 진행한 idle + hover + high-Hz 구간이 500ms 초기 배회 타이머를 이미 지났으므로 새 배회를 시작한다.
    expect(runtime.startRoamNow()).toBe(true);
    clock.flushRaf(50);
    expect(runtime.getPerfStats().renderState).toBe("moving");
    expect(runtime.getPerfStats().idleThrottled).toBe(false);
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_ACTIVE_TARGET_FPS);
    advanceUntilRest(clock, runtime);
    runtime.stopRoamNow();
    expect(clock.flushRaf(16)).toBe(0);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");
    runtime.syncActors([{ ...spec, state: "running", activity: "think" }]);
    advanceUntilRest(clock, runtime);

    // 숨김(setVisible(false)) 시 이동 중이더라도 즉시 rAF와 배회 타이머가 모두 중단된다.
    expect(runtime.startRoamNow()).toBe(true);
    expect(runtime.getPerfStats().movingActorCount).toBe(1);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    clock.flushRaf(50);
    expect(runtime.getPerfStats().renderState).toBe("moving");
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
    runtime.syncActors([]);
    expect(clock.flushRaf(16)).toBe(1);
    expect(renderCalls.at(-1)).toBe(0); // clear the last silhouette once
    expect(runtime.getPerfStats().renderState).toBe("empty-stopped");
    expect(clock.pendingTimerCount()).toBe(0);
    expect(clock.flushRaf(16)).toBe(0);
    runtime.syncActors([spec]);
    expect(clock.flushRaf(16)).toBe(1);
    expect(renderCalls.at(-1)).toBe(1);
    runtime.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(clock.pendingRafCount()).toBe(0);
    expect(clock.pendingTimerCount()).toBe(0);
  });

  it("keeps a working commodore in its work pose instead of starting a leisure emote", () => {
    const sim = createCompanionRoamSimulation({ x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 }, { random: () => 0.98 });
    sim.syncActors([makeActorSpec({ commodoreId: "focused-editor", state: "running", workStep: "edit" })]);
    sim.startAutonomousCycle();
    sim.step(0.05);
    expect(sim.getActorPoses()[0]?.worldAnim).toBe("work-edit");
  });

  it("keeps World director and Companion simulation in pose and expression parity for the same commodore state", () => {
    const director = createChoreographyDirector(new Scene());
    const sim = createCompanionRoamSimulation({ x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 });
    const nearPlayer = new Vector3(10, 0, 14);
    const stayInPlace = (_cx: number, _cz: number, nx: number, nz: number) => ({ x: nx, z: nz });
    const worldOnly = {
      subtitle: "사령관",
      zoneId: "village:cmd-policy",
      homeX: 10,
      homeZ: 10,
      summaryLines: [] as readonly string[],
    };
    const toWorldSpec = (spec: TestCommodore): WorldActorSpec => ({ ...spec, ...worldOnly });

    const poseOf = (spec: TestCommodore, elapsed: number) => {
      sim.syncActors([spec]);
      director.syncActors([toWorldSpec(spec)]);
      sim.step(0.05);
      director.update(0.05, elapsed, 0, nearPlayer, null, () => false, stayInPlace);
      const companion = sim.getActorPoses()[0]!;
      const world = director.motions.get(spec.id)!;
      return {
        companion: { worldAnim: companion.worldAnim, expression: companion.expression },
        world: { worldAnim: world.worldAnim, expression: world.expression },
      };
    };

    try {
      const idle = poseOf(makeActorSpec({ commodoreId: "cmd-policy", state: "idle" }), 1.05);
      expect(idle.companion).toEqual(idle.world);

      const working = poseOf(
        makeActorSpec({ commodoreId: "cmd-policy", state: "running", activity: "run", workStep: "edit" }),
        1.1,
      );
      expect(working.companion).toEqual(working.world);
      expect(working.companion).not.toEqual(idle.companion);

      // 턴 진행 중 결정 대기(state="decision" + workStep 유지) 시 두 표면 모두 주의 환기(wave/surprised)로 일치한다.
      const decisionPending = poseOf(
        makeActorSpec({
          commodoreId: "cmd-policy",
          state: "decision",
          activity: "think",
          workStep: "think",
          needsAttention: true,
          askCount: 1,
        }),
        2.5,
      );
      // 초기 surprised 전환 직후 안정된 주의 환기 포즈 비교를 위해 1초 전진한다.
      sim.step(0.1);
      for (let i = 0; i < 10; i += 1) {
        sim.step(0.1);
        director.update(0.1, 2.6 + i * 0.1, 0, nearPlayer, null, () => false, stayInPlace);
      }
      const settledComp = sim.getActorPoses()[0]!;
      const settledWorld = director.motions.get("commodore:cmd-policy")!;
      expect({ worldAnim: settledComp.worldAnim, expression: settledComp.expression }).toEqual({
        worldAnim: settledWorld.worldAnim,
        expression: settledWorld.expression,
      });
      expect(settledComp.worldAnim).toBe("wave");
      expect(settledComp.expression).toBe("surprised");
      expect(decisionPending.companion.expression).toBe("surprised");

      // 결정 대기 해제 시 두 표면 모두 정상 유휴 포즈로 복귀한다.
      const decisionCleared = poseOf(
        makeActorSpec({
          commodoreId: "cmd-policy",
          state: "idle",
          activity: null,
          workStep: null,
          needsAttention: false,
          askCount: 0,
        }),
        4.0,
      );
      expect(decisionCleared.companion).toEqual(decisionCleared.world);
      expect(decisionCleared.companion.worldAnim).toBe("idle");
    } finally {
      director.dispose();
    }
  });

  it("propagates live fuzz, hat distinctions, and shared rig signature invariance through the 3D runtime", () => {
    const clock = createFakeClock();
    const { adapter, renderedFuzzes, renderedPoses } = createMockRendererAdapter();

    const specNullHat = makeActorSpec({ commodoreId: "cmd-fuzz", hat: null });
    const specNoneHat = makeActorSpec({ commodoreId: "cmd-fuzz", hat: "none" });
    const specCrownHat = makeActorSpec({ commodoreId: "cmd-fuzz", hat: "crown" });

    // 모자 변경(null / "none" / "crown")은 공용 리그 재생성 시그니처를 바꾸지 않는다.
    expect(buildWorldActorRigSignature(specNullHat)).toBe(buildWorldActorRigSignature(specNoneHat));
    expect(buildWorldActorRigSignature(specNoneHat)).toBe(buildWorldActorRigSignature(specCrownHat));

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 10_000,
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
    });

    runtime.syncActors([specNullHat]);
    clock.flushRaf(16);
    expect(renderedFuzzes).toEqual([DEFAULT_AVATAR_FUZZ]);
    expect(renderedPoses.at(-1)?.[0]?.spec.hat).toBeNull();
    expect(runtime.getPerfStats().rafActive).toBe(true);

    // 전역 avatarFuzz 변경 시 다음 프레임에 반영된다.
    runtime.setFuzz(0.6);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    clock.flushRaf(16);
    expect(renderedFuzzes).toEqual([DEFAULT_AVATAR_FUZZ, 0.6]);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");

    // 동일 fuzz 재설정 시 중복 렌더(rAF)를 예약하지 않는다.
    runtime.setFuzz(0.6);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    expect(clock.flushRaf(16)).toBe(0);

    // hat: null -> "none" -> "crown" 전이를 구분해 1프레임씩 반영한다.
    runtime.syncActors([specNoneHat]);
    clock.flushRaf(16);
    expect(renderedPoses.at(-1)?.[0]?.spec.hat).toBe("none");
    expect(runtime.getPerfStats().rafActive).toBe(true);

    runtime.syncActors([specCrownHat]);
    clock.flushRaf(16);
    expect(renderedPoses.at(-1)?.[0]?.spec.hat).toBe("crown");
    expect(runtime.getPerfStats().rafActive).toBe(true);

    runtime.dispose();
  });

  it("separates click from drag, locks passthrough during drag, snaps to edges, and supports quick step-aside", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const passthroughLog: boolean[] = [];
    const dragStates: boolean[] = [];
    const selections: CompanionActorSelection[] = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 10_000,
      roamConfig: {
        restMinMs: 10_000,
        restMaxMs: 10_000,
        settleDurationSec: 0.12,
      },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      onDragStateChange: (dragging) => dragStates.push(dragging),
      callbacks: {
        onPointerPassthroughChange: (passthrough) => passthroughLog.push(passthrough),
        onSelectCommodore: (selection) => selections.push(selection),
      },
    });

    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-drag", name: "보리" })]);
    clock.flushRaf(16);

    const initial = runtime.getPerfStats().actors[0]!;

    // 1. 짧은 클릭(임계 6px 미만 미세 흔들림 포함)은 대화 선택 payload(몸 중심 DIP)를 전달한다.
    expect(runtime.handlePointerDown(initial.hitX, initial.hitY, 1)).toBe("cmd-drag");
    runtime.handlePointerMove(initial.hitX + COMPANION_DRAG_THRESHOLD_PX - 3, initial.hitY + 1, 1);
    const clickSel = runtime.handlePointerUp(initial.hitX + 2, initial.hitY + 1, 1);
    expect(clickSel).not.toBeNull();
    expect(selections).toHaveLength(1);
    expect(selections[0]?.commodoreId).toBe("cmd-drag");
    expect(Math.abs(selections[0]!.anchor.x - initial.hitX)).toBeLessThanOrEqual(2);
    expect(Math.abs(selections[0]!.anchor.y - initial.hitY)).toBeLessThanOrEqual(2);
    expect(dragStates).toEqual([]);

    // 선택 해제 후 드래그 테스트.
    runtime.setSelectedCommodore(null);
    advanceUntilRest(clock, runtime);

    // 2. 드래그(>= 6px) 중에는 캔버스 이탈·빠른 이동이 와도 pointerPassthrough=false로 고정되고 대화창을 열지 않는다.
    const beforeDrag = runtime.getPerfStats().actors[0]!;
    passthroughLog.length = 0;
    expect(runtime.handlePointerDown(beforeDrag.hitX, beforeDrag.hitY, 2)).toBe("cmd-drag");
    // 하단 가장자리 자석 반경(56px) 안으로 끌어다 놓는다.
    const targetDropX = 360;
    const targetDropY = 800 - Math.round(COMPANION_EDGE_SNAP_THRESHOLD_PX * 0.5);
    runtime.handlePointerMove(targetDropX, targetDropY, 2);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().draggingCommodoreId).toBe("cmd-drag");
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);

    // 드래그 중 mouseleave나 외부 커서 동기화가 들어와도 통과가 true로 풀리지 않는다.
    runtime.handlePointerLeave();
    runtime.syncExternalPointer(null);
    runtime.syncExternalPointer({ x: 10, y: 10 });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    expect(passthroughLog.every((v) => v === false)).toBe(true);

    // 드래그 놓기: 대화창 선택은 발생하지 않고 하단 가장자리 스냅 후 위치가 정착한다.
    expect(runtime.handlePointerUp(targetDropX, targetDropY, 2)).toBeNull();
    expect(selections).toHaveLength(1);
    expect(dragStates).toEqual([true, false]);

    advanceUntilRest(clock, runtime);
    const afterSnap = runtime.getPerfStats().actors[0]!;
    expect(afterSnap.snappedEdge).toBe("bottom");
    expect(runtime.getPerfStats().rafActive).toBe(true);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");

    // 3. 잠깐 비키기(우클릭 contextmenu): 커서 위치에서 떨어진 빈 가장자리로 빠르게 이동하고 정착한다.
    const cursorX = afterSnap.hitX;
    const cursorY = afterSnap.hitY;
    expect(runtime.handleContextMenu(cursorX, cursorY)).toBe("cmd-drag");
    expect(runtime.getPerfStats().rafActive).toBe(true);
    advanceUntilRest(clock, runtime);
    const afterAside = runtime.getPerfStats().actors[0]!;
    expect(Math.hypot(afterAside.x - cursorX, afterAside.y - cursorY)).toBeGreaterThan(80);
    expect(afterAside.snappedEdge).not.toBeNull();
    expect(runtime.getPerfStats().rafActive).toBe(true);
    expect(runtime.getPerfStats().renderState).toBe("idle-animating");
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    // 4. 외부 커서 동기화(macOS 비활성 오버레이): 빈 곳은 통과 유지, 몸통 위에서 통과 해제,
    //    정지 커서에서 몽글이 벗어나거나 반대로 정지 커서 위로 몽글이 걸어와도 같은 hit 판정으로 전환된다.
    runtime.syncExternalPointer({ x: 20, y: 20 });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);
    runtime.syncExternalPointer({ x: afterAside.hitX, y: afterAside.hitY });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    expect(runtime.getPerfStats().hoveredCommodoreId).toBe("cmd-drag");
    // 정지 커서 상태에서 몽글이 비켜 이동하면 추가 커서 이벤트 없이도 통과가 복원된다.
    expect(runtime.stepAsideActor("cmd-drag", afterAside.hitX, afterAside.hitY)).toBe(true);
    advanceUntilRest(clock, runtime);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);
    // 걷기 시작 뒤 진행 방향 앞 빈 곳에 정지 커서를 두면 추가 커서 이벤트 없이도 몽글 도착 시 통과가 해제된다.
    expect(runtime.startRoamNow()).toBe(true);
    clock.flushRaf(16);
    const stepA = runtime.getPerfStats().actors[0]!;
    clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
    clock.flushRaf(0);
    clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
    clock.flushRaf(0);
    const stepB = runtime.getPerfStats().actors[0]!;
    const moveLen = Math.hypot(stepB.hitX - stepA.hitX, stepB.hitY - stepA.hitY);
    expect(moveLen).toBeGreaterThan(0);
    const aheadDist = stepB.hitRadius + 14;
    const aheadX = stepB.hitX + ((stepB.hitX - stepA.hitX) / moveLen) * aheadDist;
    const aheadY = stepB.hitY + ((stepB.hitY - stepA.hitY) / moveLen) * aheadDist;
    runtime.syncExternalPointer({ x: aheadX, y: aheadY });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);
    let hitWhileStationary = false;
    for (let i = 0; i < 40; i += 1) {
      if (clock.pendingRafCount() > 0) {
        clock.flushRaf(COMPANION_CALM_FRAME_INTERVAL_MS);
      } else {
        clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
        clock.flushRaf(0);
      }
      if (!runtime.getPerfStats().pointerPassthrough) {
        hitWhileStationary = true;
        break;
      }
    }
    expect(hitWhileStationary).toBe(true);
    runtime.syncExternalPointer(null);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    runtime.dispose();
  });

  it("cycles diverse finite autonomous behaviors and real decision pending/clear without stopping the visible rig", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    let seed = 0.19;
    const deterministicRandom = (): number => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 500,
      roamConfig: {
        walkSpeedPxPerSec: 360,
        restMinMs: 4_000,
        restMaxMs: 4_000,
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

    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-varied", name: "보리" })]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().rafActive).toBe(true);

    // 여러 자율 주기를 돌며 보행 외 서로 구별되는 유한 행동들이 관찰되고 휴식 중에도 리그는 계속 그린다.
    const observedAnims = new Set<string>();
    const observedBehaviors = new Set<string>();
    for (let cycle = 0; cycle < 10; cycle += 1) {
      expect(runtime.startAutonomousCycleNow()).toBe(true);
      advanceUntilRest(clock, runtime, () => {
        const actor = runtime.getPerfStats().actors[0]!;
        observedAnims.add(actor.worldAnim);
        observedBehaviors.add(actor.behaviorKind);
      });
      expect(runtime.getPerfStats().rafActive).toBe(true);
      expect(runtime.getPerfStats().renderState).toBe("idle-animating");
      const framesAtRest = runtime.getPerfStats().framesRendered;
      clock.advanceTimers(COMPANION_IDLE_FRAME_INTERVAL_MS);
      expect(clock.flushRaf(0)).toBe(1);
      expect(runtime.getPerfStats().framesRendered).toBe(framesAtRest + 1);
    }

    const nonWalkBehaviors = [...observedBehaviors].filter((b) => b !== "walk" && b !== "idle");
    expect(nonWalkBehaviors.length).toBeGreaterThanOrEqual(3);
    expect(observedAnims.size).toBeGreaterThanOrEqual(3);

    // A. 실제 결정 대기 발생(턴 중 workStep이 남아 있어도 decision/needsAttention 우선) -> 유한 주의 펄스.
    runtime.syncActors([
      makeActorSpec({
        commodoreId: "cmd-varied",
        name: "보리",
        state: "decision",
        activity: "edit",
        workStep: "edit",
        needsAttention: true,
        askCount: 1,
      }),
    ]);
    advanceUntilRest(clock, runtime);
    const pendingActor = runtime.getPerfStats().actors[0]!;
    expect(pendingActor.needsAttention).toBe(true);
    expect(pendingActor.worldAnim).toBe("wave");
    expect(pendingActor.expression).toBe("surprised");
    expect(runtime.getPerfStats().rafActive).toBe(true);

    // 결정 대기 중 자율 주기가 깨어나도 딴청 부리지 않고 유한 주의 펄스 뒤 원래 자세로 돌아간다.
    expect(runtime.startAutonomousCycleNow()).toBe(true);
    clock.flushRaf(50);
    expect(runtime.getPerfStats().actors[0]?.behaviorKind).toBe("attention");
    advanceUntilRest(clock, runtime);
    expect(runtime.getPerfStats().rafActive).toBe(true);

    // 실제 결정 해제 시 주의 환기가 즉시 풀리고 유휴 상태로 안착한다.
    runtime.syncActors([
      makeActorSpec({
        commodoreId: "cmd-varied",
        name: "보리",
        state: "idle",
        activity: null,
        workStep: null,
        needsAttention: false,
        askCount: 0,
      }),
    ]);
    advanceUntilRest(clock, runtime);
    const clearedActor = runtime.getPerfStats().actors[0]!;
    expect(clearedActor.needsAttention).toBe(false);
    expect(clearedActor.worldAnim).toBe("idle");
    expect(runtime.getPerfStats().rafActive).toBe(true);

    runtime.dispose();
  });

  it("isolates multiple commodores across selection, dragging, SSE clear/asks, and close-neighbor hit testing", async () => {
    const encoder = new TextEncoder();
    const sseHandle: {
      push: ((chunk: string) => void) | null;
      close: (() => void) | null;
    } = { push: null, close: null };

    const commA: ConsoleCommodoreSummary = {
      commodoreId: "cmd-a",
      alias: "보리",
      label: "Bori",
      theaters: [{ theaterId: "th-1", label: "fleet-harness", status: "available" }],
      active: true,
      run: { phase: "idle", totals: { ...EMPTY_RUN_TOTALS, session: 1 } },
    };
    const commB: ConsoleCommodoreSummary = {
      commodoreId: "cmd-b",
      alias: "솔",
      label: "Sol",
      theaters: [{ theaterId: "th-2", label: "fleet-web", status: "available" }],
      active: true,
      run: { phase: "idle", totals: { ...EMPTY_RUN_TOTALS, session: 1 } },
    };

    const transport: CompanionHostTransport = {
      request: vi.fn(async (_connectionId: string, contractPath: string): Promise<Response> => {
        if (contractPath === COMMODORE_ROUTES.list) {
          return new Response(JSON.stringify({ commodores: [commA, commB], order: ["cmd-a", "cmd-b"] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === AVATARS_API_PATH) {
          return new Response(
            JSON.stringify({
              avatars: {
                [commodoreAvatarKey("cmd-a")]: { base: 17, tone: null, origin: 1 },
                [commodoreAvatarKey("cmd-b")]: { base: 18, tone: null, origin: 1 },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (contractPath === "/api/v1/commodore/state") {
          return new Response(JSON.stringify({ asks: { open: 0, objectives: {} } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({ avatarFuzz: DEFAULT_AVATAR_FUZZ }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("not found", { status: 404 });
      }) as CompanionHostTransport["request"],
      openEventsSocket: vi.fn(async () => {
        const fake = createFakeCompanionEventsSocket();
        sseHandle.push = fake.push;
        sseHandle.close = fake.close;
        return fake.socket;
      }),
    };

    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const selections: CompanionActorSelection[] = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 10_000,
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      callbacks: {
        onSelectCommodore: (selection) => selections.push(selection),
      },
    });

    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      transport,
      locale: "ko",
      onActorsChanged(actors) {
        runtime.syncActors(actors);
      },
    });

    await vi.waitFor(() => {
      expect(source.getActors()).toHaveLength(2);
      expect(sseHandle.push).not.toBeNull();
    });
    clock.flushRaf(16);

    // 두 사령관의 고유 정체성·외형 분리 확인.
    expect(source.getActors().map((a) => ({ id: a.commodoreId, name: a.name, baseId: a.baseId }))).toEqual([
      { id: "cmd-a", name: "보리", baseId: 17 },
      { id: "cmd-b", name: "솔", baseId: 18 },
    ]);

    // SSE로 cmd-b에만 결정 대기가 오면 cmd-b만 decision이 되고 cmd-a는 영향을 받지 않는다.
    sseHandle.push!(
      `event: ${COMMODORE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "state",
          commodoreId: "cmd-b",
          theaterIds: ["th-2"],
          change: "asks",
          state: {
            description: { text: "", rev: 0, updatedAt: 0 },
            asks: [{ id: "ask-b", at: 1, reason: "confirm", objectiveId: null, questions: [] }],
          },
        })}\n\n`,
    );
    await vi.waitFor(() => {
      const a = source.getActors().find((item) => item.commodoreId === "cmd-a");
      const b = source.getActors().find((item) => item.commodoreId === "cmd-b");
      expect(a?.needsAttention).toBe(false);
      expect(b?.needsAttention).toBe(true);
    });

    // SSE clear 이벤트도 결정 대기를 즉시 해제한다.
    sseHandle.push!(
      `event: ${COMMODORE_CHANNEL}\n`
        + `data: ${JSON.stringify({
          op: "state",
          commodoreId: "cmd-b",
          theaterIds: ["th-2"],
          change: "clear",
          state: {
            description: { text: "", rev: 0, updatedAt: 0 },
            asks: [],
          },
        })}\n\n`,
    );
    await vi.waitFor(() => {
      const b = source.getActors().find((item) => item.commodoreId === "cmd-b");
      expect(b?.needsAttention).toBe(false);
    });

    // 각 몽글을 클릭하면 해당 사령관 ID·라벨·몸 중심 앵커만 정확히 선택된다.
    clock.flushRaf(16);
    const actorA = runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-a")!;
    const actorB = runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-b")!;

    runtime.handlePointerDown(actorA.hitX, actorA.hitY, 10);
    runtime.handlePointerUp(actorA.hitX, actorA.hitY, 10);
    expect(selections.at(-1)?.commodoreId).toBe("cmd-a");
    expect(selections.at(-1)?.displayLabel).toBe("보리");
    expect(runtime.getPerfStats().selectedCommodoreId).toBe("cmd-a");

    runtime.handlePointerDown(actorB.hitX, actorB.hitY, 11);
    runtime.handlePointerUp(actorB.hitX, actorB.hitY, 11);
    expect(selections.at(-1)?.commodoreId).toBe("cmd-b");
    expect(selections.at(-1)?.displayLabel).toBe("솔");
    expect(runtime.getPerfStats().selectedCommodoreId).toBe("cmd-b");

    // B가 선택된 상태에서 A를 드래그해도 B의 선택이나 대화창 요청에 간섭하지 않는다.
    const countBeforeDragA = selections.length;
    runtime.handlePointerDown(actorA.hitX, actorA.hitY, 12);
    runtime.handlePointerMove(actorA.hitX + 90, actorA.hitY - 40, 12);
    clock.flushRaf(16);
    runtime.handlePointerUp(actorA.hitX + 90, actorA.hitY - 40, 12);
    expect(selections).toHaveLength(countBeforeDragA);
    expect(runtime.getPerfStats().selectedCommodoreId).toBe("cmd-b");

    // 오선택 회귀: 인접한 두 몽글 중 A 몸통 코어 안을 클릭하면 y가 2px 더 큰 B의 외곽 여유 반경에 뺏기지 않는다.
    const picked = pickCompanionHitTarget(
      [
        { item: "cmd-a", y: 300, hitX: 200, hitY: 282, hitRadius: 24 },
        { item: "cmd-b", y: 302, hitX: 232, hitY: 284, hitRadius: 24 },
      ],
      210,
      282,
    );
    expect(picked).toBe("cmd-a");

    sseHandle.close?.();
    source.dispose();
    runtime.dispose();
  });

  it("keeps hover and click unlocked across DOM mouseleave/blur while external cursor remains inside overlay, and restores click-through on empty move or external exit", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const passthroughLog: boolean[] = [];
    const selections: CompanionActorSelection[] = [];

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
        onSelectCommodore: (selection) => selections.push(selection),
      },
    });

    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-dwell", name: "실클릭 확인" })]);
    clock.flushRaf(16);
    const actor = runtime.getPerfStats().actors[0]!;

    // 1. 호스트 외부 커서 동기화가 몸통 위에 진입해 클릭 통과를 해제한다.
    runtime.syncExternalPointer({ x: actor.hitX, y: actor.hitY });
    expect(runtime.getPerfStats().hoveredCommodoreId).toBe("cmd-dwell");
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);

    // 2. 커서가 정지해 추가 companion.pointerChanged가 오지 않는 동안 DOM mouseleave/blur가 들어와도
    //    외부 커서가 오버레이 안에 있는 한 hover·passthrough=false가 무너지지 않아 네이티브 클릭이 성립한다.
    passthroughLog.length = 0;
    runtime.handlePointerLeave();
    runtime.handlePointerCancel();
    runtime.handlePointerLeave();
    clock.flushRaf(16);
    expect(runtime.getPerfStats().hoveredCommodoreId).toBe("cmd-dwell");
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    expect(passthroughLog).toEqual([]);

    expect(runtime.handlePointerDown(actor.hitX, actor.hitY, 1)).toBe("cmd-dwell");
    expect(runtime.handlePointerUp(actor.hitX, actor.hitY, 1)?.commodoreId).toBe("cmd-dwell");
    expect(selections).toHaveLength(1);

    // 3. 빈 곳으로의 DOM 이동은 즉시 클릭 통과를 복원한다.
    runtime.handlePointerMove(20, 20, 1);
    expect(runtime.getPerfStats().hoveredCommodoreId).toBeNull();
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    // 4. 호스트 외부 커서가 오버레이 밖으로 나가면(null) 통과가 복원되고, 이후 DOM 단독 경로의 mouseleave도 정상 동작한다.
    runtime.syncExternalPointer({ x: actor.hitX, y: actor.hitY });
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    runtime.syncExternalPointer(null);
    expect(runtime.getPerfStats().hoveredCommodoreId).toBeNull();
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    runtime.handlePointerMove(actor.hitX, actor.hitY, 2);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    runtime.handlePointerLeave();
    expect(runtime.getPerfStats().hoveredCommodoreId).toBeNull();
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    runtime.dispose();
  });

  it("keeps hover, click, chat anchor, drag, contextmenu, and resize in OS DIP across non-default overlay zoom levels (120% and 83.3%)", async () => {
    const workArea: CompanionWorkArea = { x: 0, y: 30, width: 2560, height: 1284, scaleFactor: 2 };
    const passthroughLog: boolean[] = [];
    const selections: CompanionActorSelection[] = [];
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
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
      Object.defineProperty(event, "pointerId", { value: pointerId });
      act(() => {
        target.dispatchEvent(event);
      });
      return event;
    };

    const container = document.createElement("div");
    document.body.appendChild(container);
    webglResizeCalls.length = 0;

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
            selectedCommodoreId: null,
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
              onSelectCommodore(selection) {
                selections.push(selection);
              },
            },
          },
        );
      });

      const canvas = container.querySelector<HTMLCanvasElement>("canvas.companion-overlay-canvas");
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

      runtimeHandle!.syncActors([makeActorSpec({ commodoreId: "cmd-zoom", name: "줌 확인" })]);
      flushFrame(16);
      const initialActor = runtimeHandle!.getPerfStats().actors[0]!;
      expect(canvas!.width).toBe(5120);
      expect(canvas!.height).toBe(2568);

      // 1) +1 zoom (120%): external DIP pointer enters hover (passthrough=false), then DOM pointermove
      //    at the SAME physical point expressed in zoomed CSS (~hit/1.2) must NOT flip passthrough false -> true.
      passthroughLog.length = 0;
      act(() => {
        mounted.syncExternalPointer({ x: initialActor.hitX, y: initialActor.hitY });
      });
      expect(runtimeHandle!.getPerfStats().hoveredCommodoreId).toBe("cmd-zoom");
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);

      const css120X = initialActor.hitX / 1.2;
      const css120Y = initialActor.hitY / 1.2;
      dispatchPointer(window, "pointermove", css120X, css120Y, 1);
      expect(runtimeHandle!.getPerfStats().hoveredCommodoreId).toBe("cmd-zoom");
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);
      expect(passthroughLog).toEqual([false]);

      // Left-click (pointerdown + pointerup) at 120% CSS coordinates selects the commodore with an OS DIP anchor.
      dispatchPointer(canvas!, "pointerdown", css120X, css120Y, 1);
      dispatchPointer(window, "pointerup", css120X, css120Y, 1);
      expect(selections).toHaveLength(1);
      expect(selections[0]?.commodoreId).toBe("cmd-zoom");
      expect(Math.abs(selections[0]!.anchor.x - initialActor.hitX)).toBeLessThanOrEqual(2);
      expect(Math.abs(selections[0]!.anchor.y - initialActor.hitY)).toBeLessThanOrEqual(2);

      // Moving to empty space in 120% CSS restores click-through.
      dispatchPointer(window, "pointermove", 24 / 1.2, 24 / 1.2, 1);
      expect(runtimeHandle!.getPerfStats().hoveredCommodoreId).toBeNull();
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(true);

      // 2) Drag equivalence at 120% zoom: dragging by (+120, -60) OS DIP moves the actor by (+120, -60) DIP without opening chat.
      runtimeHandle!.setSelectedCommodore(null);
      const beforeDrag = runtimeHandle!.getPerfStats().actors[0]!;
      const dragDeltaX = 120;
      const dragDeltaY = -60;
      dispatchPointer(canvas!, "pointerdown", beforeDrag.hitX / 1.2, beforeDrag.hitY / 1.2, 2);
      dispatchPointer(window, "pointermove", (beforeDrag.hitX + dragDeltaX) / 1.2, (beforeDrag.hitY + dragDeltaY) / 1.2, 2);
      flushFrame(16);
      expect(runtimeHandle!.getPerfStats().draggingCommodoreId).toBe("cmd-zoom");
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);
      dispatchPointer(window, "pointerup", (beforeDrag.hitX + dragDeltaX) / 1.2, (beforeDrag.hitY + dragDeltaY) / 1.2, 2);
      flushFrame(16);
      const afterDrag = runtimeHandle!.getPerfStats().actors[0]!;
      expect(selections).toHaveLength(1);
      expect(Math.abs((afterDrag.x - beforeDrag.x) - dragDeltaX)).toBeLessThanOrEqual(4);
      expect(Math.abs((afterDrag.y - beforeDrag.y) - dragDeltaY)).toBeLessThanOrEqual(4);

      // Right-click (contextmenu) at 120% CSS hits the actor and starts step-aside instead of missing.
      const contextEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: afterDrag.hitX / 1.2,
        clientY: afterDrag.hitY / 1.2,
      });
      canvas!.dispatchEvent(contextEvent);
      expect(contextEvent.defaultPrevented).toBe(true);
      flushFrame(16);
      expect(runtimeHandle!.getPerfStats().actors[0]!.moving).toBe(true);
      runtimeHandle!.stopRoamNow();
      flushFrame(16);

      // 3) -1 zoom (83.3%) + window resize must NOT overwrite OS DIP workArea / canvas pixel buffer with CSS innerWidth/innerHeight.
      const resizeCountBefore = webglResizeCalls.length;
      applyZoomViewport(1 / 1.2);
      window.dispatchEvent(new Event("resize"));
      flushFrame(16);
      expect(webglResizeCalls.length).toBe(resizeCountBefore);
      expect(canvas!.width).toBe(5120);
      expect(canvas!.height).toBe(2568);

      const actorAtMinusOne = runtimeHandle!.getPerfStats().actors[0]!;
      act(() => {
        mounted.syncExternalPointer({ x: actorAtMinusOne.hitX, y: actorAtMinusOne.hitY });
      });
      expect(runtimeHandle!.getPerfStats().hoveredCommodoreId).toBe("cmd-zoom");
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);

      const css83X = actorAtMinusOne.hitX * 1.2;
      const css83Y = actorAtMinusOne.hitY * 1.2;
      dispatchPointer(window, "pointermove", css83X, css83Y, 3);
      expect(runtimeHandle!.getPerfStats().hoveredCommodoreId).toBe("cmd-zoom");
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(false);

      dispatchPointer(canvas!, "pointerdown", css83X, css83Y, 3);
      dispatchPointer(window, "pointerup", css83X, css83Y, 3);
      expect(selections).toHaveLength(2);
      expect(selections[1]?.commodoreId).toBe("cmd-zoom");
      expect(Math.abs(selections[1]!.anchor.x - actorAtMinusOne.hitX)).toBeLessThanOrEqual(2);
      expect(Math.abs(selections[1]!.anchor.y - actorAtMinusOne.hitY)).toBeLessThanOrEqual(2);

      // Empty space at -1 zoom restores click-through.
      dispatchPointer(window, "pointermove", 24 * 1.2, 24 * 1.2, 3);
      expect(runtimeHandle!.getPerfStats().hoveredCommodoreId).toBeNull();
      expect(runtimeHandle!.getPerfStats().pointerPassthrough).toBe(true);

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

  it("projects attention badge only for needsAttention and hover nametag only on hover without breaking click-through (P1)", async () => {
    const workArea: CompanionWorkArea = { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 };
    let runtimeHandle: Companion3dRuntimeHandle | null = null;
    const rafQueue: FrameRequestCallback[] = [];
    let rafNow = 0;

    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

    const flushFrame = (dtMs = 16): void => {
      rafNow += dtMs;
      const batch = rafQueue.splice(0, rafQueue.length);
      act(() => {
        for (const cb of batch) cb(rafNow);
      });
    };

    const container = document.createElement("div");
    document.body.appendChild(container);

    try {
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
            selectedCommodoreId: null,
          },
          {
            transport,
            initialRoamDelayMs: 60_000,
            onRuntimeReady(rt) {
              runtimeHandle = rt;
            },
          },
        );
      });

      // 평소(주의 대기 없음·호버 없음)에는 배지·이름표 DOM을 전혀 렌더하지 않고,
      // 질문 대기(askCount > 0)는 `?`, 목표 확인 대기(needsAttention && askCount === 0)는 `!`로 구분한다.
      runtimeHandle!.syncActors([
        makeActorSpec({ commodoreId: "cmd-quiet", name: "토리", needsAttention: false, askCount: 0 }),
        makeActorSpec({ commodoreId: "cmd-ask", name: "도리", state: "decision", needsAttention: true, askCount: 1 }),
        makeActorSpec({ commodoreId: "cmd-obj", name: "콩이", state: "decision", needsAttention: true, askCount: 0 }),
      ]);
      flushFrame(16);

      expect(container.querySelector('[data-companion-attention-badge="cmd-quiet"]')).toBeNull();
      const askBadge = container.querySelector<HTMLElement>('[data-companion-attention-badge="cmd-ask"]');
      expect(askBadge?.textContent).toBe("?");
      expect(askBadge?.dataset.attentionKind).toBe("ask");
      expect(askBadge?.getAttribute("aria-label")).toContain("도리");
      const objBadge = container.querySelector<HTMLElement>('[data-companion-attention-badge="cmd-obj"]');
      expect(objBadge?.textContent).toBe("!");
      expect(objBadge?.dataset.attentionKind).toBe("objective");
      expect(objBadge?.getAttribute("aria-label")).toContain("콩이");
      expect(container.querySelector('[data-companion-nametag="cmd-quiet"]')).toBeNull();
      expect(container.querySelector('[data-companion-nametag="cmd-ask"]')).toBeNull();
      expect(container.querySelector('[data-companion-nametag="cmd-obj"]')).toBeNull();

      // 호버 시에만 해당 사령관 이름표(이름만)가 표시되고 이탈 시 즉시 사라진다.
      const quietActor = runtimeHandle!.getPerfStats().actors.find((a) => a.commodoreId === "cmd-quiet")!;
      act(() => {
        mounted.syncExternalPointer({ x: quietActor.hitX, y: quietActor.hitY });
      });
      flushFrame(16);
      const nametag = container.querySelector<HTMLElement>('[data-companion-nametag="cmd-quiet"]');
      expect(nametag?.textContent).toBe("토리");
      expect(container.querySelector('[data-companion-nametag="cmd-ask"]')).toBeNull();

      act(() => {
        mounted.syncExternalPointer(null);
      });
      flushFrame(16);
      expect(container.querySelector('[data-companion-nametag="cmd-quiet"]')).toBeNull();

      // alwaysShowNametag 옵트인 시 전체 몽글에 이름만 표시되고, 호버 시 기존 요청 정보로 중복 없이 전환된다.
      act(() => {
        mounted.update({
          behaviorPreferences: {
            ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
            alwaysShowNametag: true,
          },
        });
      });
      flushFrame(16);
      expect(container.querySelectorAll('[data-companion-nametag]').length).toBe(3);
      const askIdleTag = container.querySelector<HTMLElement>('[data-companion-nametag="cmd-ask"]');
      expect(askIdleTag?.dataset.nametagMode).toBe("always");
      expect(askIdleTag?.textContent).toBe("도리");
      expect(askIdleTag?.querySelector('[data-ask-count]')).toBeNull();

      const askActor = runtimeHandle!.getPerfStats().actors.find((a) => a.commodoreId === "cmd-ask")!;
      act(() => {
        mounted.syncExternalPointer({ x: askActor.hitX, y: askActor.hitY });
      });
      flushFrame(16);
      expect(container.querySelectorAll('[data-companion-nametag="cmd-ask"]').length).toBe(1);
      const askHoverTag = container.querySelector<HTMLElement>('[data-companion-nametag="cmd-ask"]');
      expect(askHoverTag?.dataset.nametagMode).toBe("hover");
      expect(askHoverTag?.querySelector('[data-ask-count]')?.textContent).toContain("질문 1건");

      act(() => {
        mounted.syncExternalPointer(null);
      });
      flushFrame(16);
      const askAfterUnhover = container.querySelector<HTMLElement>('[data-companion-nametag="cmd-ask"]');
      expect(askAfterUnhover?.dataset.nametagMode).toBe("always");
      expect(askAfterUnhover?.textContent).toBe("도리");

      act(() => {
        mounted.update({
          behaviorPreferences: {
            ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
            alwaysShowNametag: false,
          },
        });
      });
      flushFrame(16);
      expect(container.querySelectorAll('[data-companion-nametag]').length).toBe(0);

      await act(async () => {
        mounted.unmount();
      });
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
      container.remove();
    }
  });

  it("distributes 18 commodores across perimeter lanes without overlap or center crowding (V2)", () => {
    const names = [
      "토리", "보리", "도리", "몽이", "구름이", "떡이",
      "솜이", "콩이", "방울이", "꽃이", "돌이", "사탕이",
      "알이", "만두", "젤리", "찰떡", "콩콩", "꽃잎",
    ];
    const specs: CompanionActorSpec[] = names.map((name, idx) =>
      makeActorSpec({ commodoreId: `cmd-${idx + 1}`, name, baseId: (idx % 18) + 1 }),
    );

    for (const area of [
      { x: 0, y: 0, width: 960, height: 540, scaleFactor: 1 },
      { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 },
    ] as const) {
      let seed = 0.41;
      const rand = (): number => {
        seed = (seed * 9301 + 49297) % 233280;
        return seed / 233280;
      };
      const sim = createCompanionRoamSimulation(area, { random: rand });
      sim.syncActors(specs);
      const poses = sim.getActorPoses();
      const bounds = sim.getSafeBounds();
      expect(poses).toHaveLength(18);

      // 모든 18명이 안전 경계 안에 위치하고 서로 최소 간격 이상 분리된다.
      let minPairDist = Number.POSITIVE_INFINITY;
      let centerIntruders = 0;
      const centerMinX = bounds.minX + (bounds.maxX - bounds.minX) * 0.16;
      const centerMaxX = bounds.minX + (bounds.maxX - bounds.minX) * 0.84;
      const centerMinY = bounds.minY + (bounds.maxY - bounds.minY) * 0.12;
      const centerMaxY = bounds.minY + (bounds.maxY - bounds.minY) * 0.72;

      for (let i = 0; i < poses.length; i += 1) {
        const a = poses[i]!;
        expect(a.x).toBeGreaterThanOrEqual(bounds.minX);
        expect(a.x).toBeLessThanOrEqual(bounds.maxX);
        expect(a.y).toBeGreaterThanOrEqual(bounds.minY);
        expect(a.y).toBeLessThanOrEqual(bounds.maxY);
        if (a.x > centerMinX && a.x < centerMaxX && a.y > centerMinY && a.y < centerMaxY) {
          centerIntruders += 1;
        }
        for (let j = i + 1; j < poses.length; j += 1) {
          const b = poses[j]!;
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < minPairDist) minPairDist = d;
        }
      }
      expect(minPairDist).toBeGreaterThanOrEqual(bounds.hitRadiusPx * 2.0);
      expect(centerIntruders).toBe(0);

      // 컴팩트 화면(960×540) 포함 18명 배치에서 같은 세로 열에 놓인 액터의 머리 위 `?`/`!` 배지가 위 몽글과 겹치지 않는다.
      const badgeVerticalClearancePx = bounds.actorSizePx * 1.9;
      for (let i = 0; i < poses.length; i += 1) {
        const a = poses[i]!;
        for (let j = i + 1; j < poses.length; j += 1) {
          const b = poses[j]!;
          if (Math.abs(a.x - b.x) < bounds.hitRadiusPx * 1.6) {
            expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(badgeVerticalClearancePx);
          }
        }
      }

      // 배회 목적지도 작업 영역 중앙 침범을 억제한다.
      expect(sim.startRoamCycle()).toBe(true);
      const roamingCenterTargets = sim.getActorPoses().filter(
        (p) => p.targetX > centerMinX && p.targetX < centerMaxX && p.targetY > centerMinY && p.targetY < centerMaxY,
      );
      expect(roamingCenterTargets.length).toBe(0);
    }
  });

  it("persists normalized drag/snap position via onActorPositionChange and restores across workArea switches (P3)", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const savedChanges: CompanionActorPositionChange[] = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1200, height: 800, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 60_000,
      roamConfig: {
        initialActorPositions: {
          "cmd-restored": { xRatio: 0.99, yRatio: 0.4, snappedEdge: "right" },
        },
      },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      callbacks: {
        onActorPositionChange: (change) => savedChanges.push(change),
      },
    });

    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-restored", name: "보리" })]);
    clock.flushRaf(16);

    const restored = runtime.getPerfStats().actors[0]!;
    expect(restored.snappedEdge).toBe("right");
    expect(Math.abs(restored.y - 800 * 0.4)).toBeLessThanOrEqual(2);

    // 다중 모니터 전환(workArea 변경) 시 저장 비율과 스냅 가장자리를 유지한다.
    runtime.setWorkArea({ x: 1200, y: 0, width: 1920, height: 1080, scaleFactor: 1 });
    clock.flushRaf(16);
    const afterMonitorSwitch = runtime.getPerfStats().actors[0]!;
    expect(afterMonitorSwitch.snappedEdge).toBe("right");
    expect(afterMonitorSwitch.x).toBeGreaterThan(1800);
    expect(Math.abs(afterMonitorSwitch.y - 1080 * 0.4)).toBeLessThanOrEqual(2);

    // 사용자가 드래그 후 놓으면 정규화 좌표와 스냅 가장자리를 콜백으로 저장한다.
    runtime.handlePointerDown(afterMonitorSwitch.hitX, afterMonitorSwitch.hitY, 7);
    runtime.handlePointerMove(480, 1080 - Math.round(COMPANION_EDGE_SNAP_THRESHOLD_PX * 0.4), 7);
    clock.flushRaf(16);
    runtime.handlePointerUp(480, 1080 - Math.round(COMPANION_EDGE_SNAP_THRESHOLD_PX * 0.4), 7);

    expect(savedChanges).toHaveLength(1);
    expect(savedChanges[0]?.commodoreId).toBe("cmd-restored");
    expect(savedChanges[0]?.snappedEdge).toBe("bottom");
    expect(savedChanges[0]!.xRatio).toBeGreaterThan(0.15);
    expect(savedChanges[0]!.xRatio).toBeLessThan(0.4);
    expect(savedChanges[0]!.yRatio).toBeGreaterThan(0.9);

    runtime.dispose();
  });

  it("isolates colliding commodoreIds across connections, projects APPROVAL_CHANNEL, and bounds incremental hydration (H1, D1, P2)", async () => {
    const encoder = new TextEncoder();
    const sseByConn = new Map<string, { readonly push: (chunk: string) => void; readonly close: () => void }>();
    const postCounts: Record<string, number> = {};
    const enabledAdmirals = new Set<string>();

    const transport: CompanionHostTransport = {
      async request(connectionId, contractPath) {
        postCounts[`${connectionId}:${contractPath}`] = (postCounts[`${connectionId}:${contractPath}`] ?? 0) + 1;
        if (contractPath === "/api/v1/settings/global") {
          return Response.json({ experiments: { admiral: enabledAdmirals.has(connectionId) } });
        }
        if (contractPath === "/api/v1/admiral/state") {
          return Response.json({
            star: { state: "working" },
            style: { tone: "amber", hat: "crown" },
            delegations: [
              { id: "open", commodoreId: "cmd-shared", openAsks: [{ id: "q" }] },
              { id: "excluded", commodoreId: "cmd-shared", excludedAt: 10, openAsks: [{ id: "old" }] },
            ],
          });
        }
        if (contractPath === COMMODORE_ROUTES.list) {
          return new Response(
            JSON.stringify({
              commodores: [
                {
                  commodoreId: "cmd-shared",
                  alias: connectionId === "home-1" ? "Home Bori" : "Remote Bori",
                  label: connectionId === "home-1" ? "Home Bori" : "Remote Bori",
                  theaters: [],
                  active: true,
                  run: {
                    phase: connectionId === "remote-1" ? "retrying" : "idle",
                    totals: EMPTY_RUN_TOTALS,
                  },
                },
              ],
              order: ["cmd-shared"],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (contractPath === AVATARS_API_PATH) {
          return new Response(JSON.stringify({ avatars: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === `/api/v1/${APPROVAL_LIST_ROUTE}`) {
          return new Response(JSON.stringify({ requests: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/commodore/state") {
          return new Response(
            JSON.stringify({
              commodoreId: "cmd-shared",
              asks: { open: connectionId === "home-1" ? 1 : 0 },
              state: { alias: "", description: { text: "", rev: 0, updatedAt: 0 }, asks: [] },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (contractPath === "/api/v1/objectives/state") {
          return new Response(JSON.stringify({ objectives: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("ok", { status: 200, headers: { "Content-Type": "application/json" } });
      },
      async openEventsSocket(connectionId) {
        const fake = createFakeCompanionEventsSocket();
        sseByConn.set(connectionId, { push: fake.push, close: fake.close });
        return fake.socket;
      },
    };

    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      connections: [
        { id: "home-1", kind: "home", label: "Home" },
        { id: "remote-1", kind: "remote", label: "Remote Lab" },
      ],
      transport,
      locale: "ko",
    });

    await vi.waitFor(() => {
      const actors = source.getActors();
      expect(actors).toHaveLength(2);
      expect(actors.find((a) => a.connectionId === "home-1")?.askCount).toBe(1);
      expect(actors.find((a) => a.connectionId === "remote-1")?.hasErrorState).toBe(true);
    });

    // APPROVAL_CHANNEL pushes pending tool approval for remote-1::cmd-shared without affecting home-1::cmd-shared.
    await vi.waitFor(() => expect(sseByConn.has("remote-1")).toBe(true));
    sseByConn.get("remote-1")!.push(
      `event: ${APPROVAL_CHANNEL}\ndata: ${JSON.stringify({
        requests: [
          {
            id: "appr-1",
            type: "computer.use",
            retention: "memory",
            status: "pending",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            payload: { commodoreId: "cmd-shared" },
          },
        ],
      })}\n\n`,
    );

    await vi.waitFor(() => {
      const remoteActor = source.getActors().find((a) => a.connectionId === "remote-1");
      expect(remoteActor?.approvalCount).toBe(1);
      expect(remoteActor?.needsAttention).toBe(true);
      const homeActor = source.getActors().find((a) => a.connectionId === "home-1");
      expect(homeActor?.approvalCount).toBe(0);
    });

    // SSE alias event triggers a debounced list refresh without re-firing 2xN state POSTs for already-hydrated commodores.
    const statePostsBefore = postCounts["home-1:/api/v1/commodore/state"] ?? 0;
    const objPostsBefore = postCounts["home-1:/api/v1/objectives/state"] ?? 0;
    sseByConn.get("home-1")!.push(
      `event: ${COMMODORE_CHANNEL}\ndata: ${JSON.stringify({
        op: "state",
        commodoreId: "cmd-shared",
        theaterIds: [],
        change: "alias",
      })}\n\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(postCounts["home-1:/api/v1/commodore/state"]).toBe(statePostsBefore);
    expect(postCounts["home-1:/api/v1/objectives/state"]).toBe(objPostsBefore);

    // Simulation isolates colliding commodoreIds by composite key and keeps bare home actorPositions compatible.
    const sim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      {
        homeConnectionId: "home-1",
        initialActorPositions: {
          "cmd-shared": { xRatio: 0.9, yRatio: 0.4, snappedEdge: "right" },
        },
      },
    );
    sim.syncActors(source.getActors());
    const poses = sim.getActorPoses();
    expect(poses).toHaveLength(2);
    const homePose = poses.find((p) => p.actorKey === buildCompanionActorKey("home-1", "cmd-shared"));
    const remotePose = poses.find((p) => p.actorKey === buildCompanionActorKey("remote-1", "cmd-shared"));
    expect(homePose?.snappedEdge).toBe("right");
    expect(remotePose?.snappedEdge).toBeNull();

    const selection = sim.getSelectionPayload("cmd-shared", "home-1");
    expect(selection?.connectionId).toBe("home-1");
    expect(selection?.openAsk).toBe(true);
    expect(selection?.nearbyAnchors).toHaveLength(1);

    // A delegated question follows both actors on its own server, including when the Admiral is hidden.
    expect(source.getSummonAdmiral()).toBeNull();
    expect(postCounts["remote-1:/api/v1/admiral/state"]).toBeUndefined();
    const setAdmiral = (id: string, enabled: boolean) => {
      if (enabled) enabledAdmirals.add(id);
      else enabledAdmirals.delete(id);
      sseByConn.get(id)!.push(`event: settings:experiments\ndata: ${JSON.stringify({ experiments: { admiral: enabled } })}\n\n`);
    };
    setAdmiral("remote-1", true);
    await vi.waitFor(() => expect(source.getSummonAdmiral()).toMatchObject({
      connectionId: "remote-1", connectionKind: "remote", connectionLabel: "Remote Lab",
      actorKind: "admiral", admiralStarState: "attention", askCount: 1, needsAttention: true,
    }));
    const remote = () => source.getActors().filter(a => a.connectionId === "remote-1");
    expect(remote().map(a => a.askCount)).toEqual([1, 1]);
    sim.syncActors(source.getActors());
    expect(sim.getSelectionPayload(COMPANION_ADMIRAL_ACTOR_ID, "remote-1")).toMatchObject({
      connectionId: "remote-1", admiral: true, openAsk: true,
    });
    expect(sim.setActorPinned(COMPANION_ADMIRAL_ACTOR_ID, true, "remote-1")?.pinned).toBe(true);
    expect(sim.setActorPinned(COMPANION_ADMIRAL_ACTOR_ID, false, "remote-1")?.pinned).toBe(false);
    setAdmiral("home-1", true);
    await vi.waitFor(() => expect(source.getSummonAdmiral()?.connectionId).toBe("home-1"));
    sseByConn.get("remote-1")!.push(`event: admiral\ndata: ${JSON.stringify({
      op: "delegation", delegation: { id: "open", commodoreId: "cmd-shared", excludedAt: 20 }, star: { state: "idle" },
    })}\n\n`);
    expect(remote().map(a => a.askCount)).toEqual([0, 0]);
    expect(source.getSummonAdmiral()?.askCount).toBe(1);
    setAdmiral("home-1", false);
    await vi.waitFor(() => expect(source.getSummonAdmiral()?.connectionId).toBe("remote-1"));

    source.dispose();
  });

  it("proportionally repositions and separates 18 unsaved actors across narrow/wide workArea roundtrips and F1 layout commands (P3, F1)", () => {
    const sim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 960, height: 540, scaleFactor: 1 },
      { random: () => 0.42 },
    );
    const specs = Array.from({ length: 18 }, (_, i) =>
      makeActorSpec({
        commodoreId: `syn-${String(i + 1).padStart(2, "0")}`,
        name: `Crew-${i + 1}`,
        baseId: (i % 18) + 1,
      }),
    );
    sim.syncActors(specs);

    const assertNoOverlapAndInBounds = () => {
      const poses = sim.getActorPoses();
      const b = sim.getSafeBounds();
      expect(poses).toHaveLength(18);
      for (const p of poses) {
        expect(p.x).toBeGreaterThanOrEqual(b.minX - 0.5);
        expect(p.x).toBeLessThanOrEqual(b.maxX + 0.5);
        expect(p.y).toBeGreaterThanOrEqual(b.minY - 0.5);
        expect(p.y).toBeLessThanOrEqual(b.maxY + 0.5);
      }
      let minDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < poses.length; i += 1) {
        for (let j = i + 1; j < poses.length; j += 1) {
          const d = Math.hypot(poses[i]!.x - poses[j]!.x, poses[i]!.y - poses[j]!.y);
          if (d < minDist) minDist = d;
        }
      }
      expect(minDist).toBeGreaterThanOrEqual(b.actorSizePx * 0.9);
    };

    // Roundtrip: 960x540 -> 480x800 -> 960x540 -> 1440x900
    expect(sim.setWorkArea({ x: 0, y: 0, width: 480, height: 800, scaleFactor: 1 })).toBe(true);
    assertNoOverlapAndInBounds();
    expect(sim.setWorkArea({ x: 0, y: 0, width: 960, height: 540, scaleFactor: 1 })).toBe(true);
    assertNoOverlapAndInBounds();
    expect(sim.setWorkArea({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 })).toBe(true);
    assertNoOverlapAndInBounds();

    // Expanded 1440x900 must spread actors beyond the old 960x540 top-left quadrant.
    const expandedPoses = sim.getActorPoses();
    expect(expandedPoses.some((p) => p.x > 1100)).toBe(true);
    expect(expandedPoses.some((p) => p.y > 700)).toBe(true);

    // P3: gatherToEdge moves actors toward the outer edges without locking snappedEdge permanently to 1D rails.
    expect(sim.gatherToEdge()).toBe(true);
    for (let i = 0; i < 120; i += 1) sim.step(0.05);
    expect(sim.getActorPoses().every((p) => p.snappedEdge === null)).toBe(true);

    expect(sim.resetPositions()).toBe(true);
    expect(sim.getActorPoses().every((p) => p.snappedEdge === null)).toBe(true);
    assertNoOverlapAndInBounds();
  });

  it("emits compound (?+!) and coral error overlay markers and adapts Retina idle DPR without drift (V1, P2)", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const observedMarkers: Array<readonly import("../shared/companion-types.js").CompanionOverlayMarker[]> = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 2560, height: 1440, scaleFactor: 2 },
      visible: true,
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000 },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      onOverlayMarkersChange: (markers) => observedMarkers.push(markers),
    });

    runtime.syncActors([
      makeActorSpec({
        commodoreId: "cmd-both",
        name: "복합 대장",
        state: "decision",
        needsAttention: true,
        askCount: 2,
        approvalCount: 1,
        hasObjectiveAttention: true,
        hat: "explorer",
      }),
      makeActorSpec({
        commodoreId: "cmd-err",
        name: "오류 대장",
        state: "error",
        needsAttention: false,
        askCount: 0,
        hasErrorState: true,
      }),
    ]);

    clock.flushRaf(16);
    const latest = observedMarkers.at(-1) ?? [];
    const bothMarker = latest.find((m) => m.commodoreId === "cmd-both");
    const errMarker = latest.find((m) => m.commodoreId === "cmd-err");
    expect(bothMarker?.attentionKind).toBe("both");
    expect(bothMarker?.hasHat).toBe(true);
    expect(errMarker?.hasErrorState).toBe(true);
    expect(runtime.getPerfStats().effectiveDpr).toBe(2);

    // Sustained Retina idle (>1.5s) steps DPR down to 1x, and hover immediately restores 2x.
    for (let i = 0; i < 20; i += 1) {
      clock.advanceTimers(COMPANION_IDLE_FRAME_INTERVAL_MS);
      clock.flushRaf(0);
    }
    expect(runtime.getPerfStats().idleThrottled).toBe(true);
    expect(runtime.getPerfStats().effectiveDpr).toBe(1);

    const target = runtime.getPerfStats().actors[0]!;
    runtime.handlePointerMove(target.hitX, target.hitY);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().idleThrottled).toBe(false);
    expect(runtime.getPerfStats().effectiveDpr).toBe(2);

    runtime.dispose();
  });

  it("re-arms idle DPR downscale after dynamic setWorkArea, keeps early_raf_wake_delta at 0, and runs 20Hz calm-motion (P1, V2)", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 },
      visible: true,
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000, random: () => 0.45 },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
    });

    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-p1", name: "보리" })]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().idleThrottled).toBe(true);
    expect(runtime.getPerfStats().effectiveDpr).toBe(2);

    // 1. 유휴 DPR 1x 진입 후, idleThrottled=true 상태에서 동적 setWorkArea(리사이즈·배율 전환) 호출 시 반드시 1x로 재무장된다(aeac3e05).
    for (let i = 0; i < 22; i += 1) {
      clock.advanceTimers(COMPANION_IDLE_FRAME_INTERVAL_MS);
      clock.flushRaf(0);
    }
    expect(runtime.getPerfStats().effectiveDpr).toBe(1);

    runtime.setWorkArea({ x: 0, y: 0, width: 1280, height: 800, scaleFactor: 1 });
    clock.flushRaf(16);
    runtime.setWorkArea({ x: 0, y: 0, width: 1600, height: 960, scaleFactor: 2 });
    clock.flushRaf(16);
    expect(runtime.getPerfStats().effectiveDpr).toBe(2);

    const idleStart = runtime.getPerfStats();
    for (let i = 0; i < 24; i += 1) {
      clock.advanceTimers(COMPANION_IDLE_FRAME_INTERVAL_MS);
      // Chromium BeginMainFrame 타임스탬프가 performance.now()보다 최대 16ms 뒤처지는 vsync 스큐를 모사한다.
      clock.flushRaf(0, i % 3 === 0 ? 16 : 0);
    }
    const idleEnd = runtime.getPerfStats();
    expect(idleEnd.idleThrottled).toBe(true);
    expect(idleEnd.effectiveDpr).toBe(1);
    // 2. 순수 유휴 12Hz 구간에서 vsync 스큐가 있어도 조기 rAF 각성(ΔrafTicks - ΔframesRendered)이 0으로 유지된다.
    expect((idleEnd.rafTicks - idleStart.rafTicks) - (idleEnd.framesRendered - idleStart.framesRendered)).toBe(0);

    // 3. 저속 산책은 24Hz calm-motion 티어로 동작하며 vsync 스큐 하에서도 early_raf_wake_delta=0을 유지한다.
    expect(runtime.startRoamNow()).toBe(true);
    clock.flushRaf(16);
    const calmStart = runtime.getPerfStats();
    expect(calmStart.renderState).toBe("calm-motion");
    expect(calmStart.targetFps).toBe(COMPANION_CALM_TARGET_FPS);
    expect(calmStart.idleThrottled).toBe(false);
    // P1: Retina calm-motion caps DPR at 1.25x to save GPU fillrate while high-rate hover/drag keeps 2x.
    expect(calmStart.effectiveDpr).toBe(1.25);
    expect(clock.pendingRafCount()).toBe(0);

    for (let i = 0; i < 6; i += 1) {
      clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
      expect(clock.pendingRafCount()).toBe(1);
      clock.flushRaf(0, i % 2 === 0 ? 16 : 0);
    }
    const calmEnd = runtime.getPerfStats();
    expect((calmEnd.rafTicks - calmStart.rafTicks) - (calmEnd.framesRendered - calmStart.framesRendered)).toBe(0);

    // 4. V2: 작업 중(running, 명시적 workStep 없음) 사령관이 자율 주기 시 work-think/read/edit 포즈 리듬을 calm-motion으로 순환한다.
    runtime.stopRoamNow();
    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-p1", name: "보리", state: "running", activity: null, workStep: null })]);
    advanceUntilRest(clock, runtime);
    expect(runtime.startAutonomousCycleNow()).toBe(true);
    clock.flushRaf(16);
    const workPerf = runtime.getPerfStats();
    expect(workPerf.renderState).toBe("calm-motion");
    expect(["work-think", "work-read", "work-edit"]).toContain(workPerf.actors[0]!.worldAnim);

    runtime.dispose();
  });

  it("supports hover-freeze, 2-person silent interaction, behaviorPreferences, resetPositions, and badgeHovering guard (H1, P2, V1)", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const observedMarkers: Array<readonly CompanionOverlayMarker[]> = [];
    const savedChanges: CompanionActorPositionChange[] = [];
    const selections: CompanionActorSelection[] = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 60_000,
      roamConfig: {
        restMinMs: 60_000,
        restMaxMs: 60_000,
        random: () => 0.35,
        initialActorPositions: {
          "home-conn::cmd-a": { xRatio: 0.45, yRatio: 0.85, snappedEdge: null },
          "home-conn::cmd-b": { xRatio: 0.52, yRatio: 0.85, snappedEdge: null },
        },
      },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      onOverlayMarkersChange: (markers) => observedMarkers.push(markers),
      callbacks: {
        onActorPositionChange: (change) => savedChanges.push(change),
        onSelectCommodore: (sel) => selections.push(sel),
      },
    });

    runtime.syncActors([
      makeActorSpec({ commodoreId: "cmd-a", name: "토리" }),
      makeActorSpec({ commodoreId: "cmd-b", name: "보리" }),
    ]);
    clock.flushRaf(16);

    // 1. 2인 무음 교류: 만남 반경(56~120px) 내 산책 시 서로 마주 보고 behaviorKind="interact" + pairInteractionCount 증가.
    expect(runtime.startRoamNow()).toBe(true);
    clock.flushRaf(16);
    clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
    clock.flushRaf(0);
    const interactPerf = runtime.getPerfStats();
    expect(interactPerf.pairInteractionCount).toBeGreaterThanOrEqual(1);
    const actorAInteract = interactPerf.actors.find((a) => a.commodoreId === "cmd-a")!;
    const actorBInteract = interactPerf.actors.find((a) => a.commodoreId === "cmd-b")!;
    expect(actorAInteract.behaviorKind).toBe("interact");
    expect(actorBInteract.behaviorKind).toBe("interact");
    expect(actorAInteract.interactingWithActorKey).toBe(actorBInteract.actorKey);
    expect(["talk", "wave", "clap", "cheer"]).toContain(actorAInteract.worldAnim);

    // 2. hover-freeze(고칠 것 4): 이동 중 커서가 닿으면 즉시 정지하고 hoverFrozen=true + behaviorKind="hover-freeze".
    runtime.stopRoamNow();
    runtime.setBehaviorPreferences({
      ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
      interactionsEnabled: false,
    });
    expect(runtime.getPerfStats().behaviorPreferences?.interactionsEnabled).toBe(false);
    expect(runtime.startRoamNow()).toBe(true);
    clock.flushRaf(16);
    const movingA = runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-a")!;
    expect(movingA.moving).toBe(true);

    runtime.handlePointerMove(movingA.hitX, movingA.hitY);
    clock.flushRaf(16);
    const frozenA = runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-a")!;
    expect(frozenA.moving).toBe(false);
    expect(frozenA.hoverFrozen).toBe(true);
    expect(frozenA.behaviorKind).toBe("hover-freeze");
    expect(observedMarkers.at(-1)?.find((m) => m.commodoreId === "cmd-a")?.hoverFrozen).toBe(true);

    runtime.handlePointerMove(12, 12);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-a")?.hoverFrozen).toBe(false);

    // 3. 하단 안전 여백 적용으로 y가 상향 클램프됨을 확인.
    runtime.stopRoamNow();
    runtime.setBehaviorPreferences({
      ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
      interactionsEnabled: false,
      bottomSafeMarginEnabled: true,
    });
    clock.flushRaf(16);
    const targetB = runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-b")!;
    expect(targetB.y).toBeLessThanOrEqual(720 - 64);

    // 4. 개별 액터 고정·해제(setActorPinned) + resetPositions 시 snappedEdge=null 및 pinned=false 초기화.
    const keyA = buildCompanionActorKey("home-conn", "cmd-a");
    expect(runtime.setActorPinned(keyA, true)).toBe(true);
    expect(savedChanges.at(-1)?.pinned).toBe(true);
    expect(runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-a")?.pinned).toBe(true);
    expect(runtime.setActorPinned(keyA, false)).toBe(true);
    const unpinnedChange = savedChanges.at(-1);
    expect(unpinnedChange?.pinned).toBe(false);
    expect(runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-a")?.pinned).toBe(false);
    const reloadedSim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      { homeConnectionId: "home-conn", initialActorPositions: { "cmd-a": unpinnedChange! } },
    );
    reloadedSim.syncActors([makeActorSpec({ connectionId: "home-conn", commodoreId: "cmd-a", name: "Alpha" })]);
    expect(reloadedSim.getActorMeta(keyA).pinned).toBe(false);
    expect(runtime.setActorPinned(keyA, true)).toBe(true);

    runtime.gatherToEdge();
    for (let i = 0; i < 40; i += 1) {
      if (clock.pendingRafCount() > 0) clock.flushRaf(50);
      else break;
    }
    expect(runtime.resetPositions()).toBe(true);
    clock.flushRaf(16);
    for (const actor of runtime.getPerfStats().actors) {
      expect(actor.snappedEdge).toBeNull();
      expect(actor.pinned).toBe(false);
    }

    // 5. V1 selectActorByKey(isSelected 마커) + badgeHovering passthrough 보호.
    const sel = runtime.selectActorByKey(keyA, "ask");
    expect(sel?.openMode).toBe("ask");
    clock.flushRaf(16);
    expect(observedMarkers.at(-1)?.find((m) => m.commodoreId === "cmd-a")?.isSelected).toBe(true);

    runtime.handlePointerMove(10, 10);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);
    runtime.setBadgeHovering(true);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    // 배지 호버 중 빈 영역 pointermove가 와도 passthrough를 true로 되돌리지 않는다.
    runtime.handlePointerMove(10, 10);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(false);
    runtime.setBadgeHovering(false);
    expect(runtime.getPerfStats().pointerPassthrough).toBe(true);

    runtime.dispose();
  });

  it("enforces phase-5 contracts: 18-actor roam separation & free roam, calm work rhythm, non-hover remote indicator, pinned drag persistence, and pause/SSE (V1, V2, P1, P3, D1, F1)", () => {
    // 1. V1 + P3: 18-actor roam with explicit roamRange="free" keeps 0 overlap and respects free-roam waypoints.
    let seed = 42;
    const rng = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const sim18 = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
      {
        behaviorPreferences: {
          motionMode: "calm",
          roamRange: "free",
          interactionsEnabled: true,
          bottomSafeMarginEnabled: false,
          remoteIndicatorEnabled: true,
          alwaysShowNametag: false,
          hideOnFullScreen: false,
          stillOnBattery: false,
          commandReactionsEnabled: true,
        },
        random: rng,
      },
    );
    const specs18 = Array.from({ length: 18 }, (_, i) =>
      makeActorSpec({
        commodoreId: `cmd-${i}`,
        name: `사령관 ${i}`,
        state: i === 0 ? "running" : "idle",
        activity: null,
        workStep: null,
      }),
    );
    sim18.syncActors(specs18);
    const actorSizePx = sim18.getSafeBounds().actorSizePx;
    let sawWorkRhythmInCalm = false;
    let sawInteriorFreeTarget = false;
    for (let step = 0; step < 300; step += 1) {
      sim18.step(0.05);
      const poses = sim18.getActorPoses();
      // V2 안 A: calm 산책 중에도 running 액터가 work-think/read/edit 포즈 리듬을 순환한다.
      if (["work-think", "work-read", "work-edit"].includes(poses[0]!.worldAnim)) {
        sawWorkRhythmInCalm = true;
      }
      for (let i = 0; i < poses.length; i += 1) {
        const a = poses[i]!;
        if (a.moving && a.targetX > 300 && a.targetX < 1140 && a.targetY > 200 && a.targetY < 620) {
          sawInteriorFreeTarget = true;
        }
        for (let j = i + 1; j < poses.length; j += 1) {
          const b = poses[j]!;
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(actorSizePx);
        }
      }
    }
    expect(sawWorkRhythmInCalm).toBe(true);
    expect(sawInteriorFreeTarget).toBe(true);

    // 2. V1 + P1 + P3: non-hover remote indicator, pinned preserved across drag, and setPaused(true) stops 0Hz.
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const observedMarkers: Array<readonly CompanionOverlayMarker[]> = [];
    const savedChanges: CompanionActorPositionChange[] = [];
    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 2 },
      visible: true,
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000 },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      onOverlayMarkersChange: (m) => observedMarkers.push(m),
      callbacks: {
        onActorPositionChange: (c) => savedChanges.push(c),
      },
    });
    runtime.syncActors([
      makeActorSpec({
        commodoreId: "remote-1",
        connectionId: "conn-remote",
        connectionKind: "remote",
        connectionLabel: "Prod",
        name: "원격",
      }),
    ]);
    clock.flushRaf(16);
    expect(observedMarkers.at(-1)?.some((m) => m.commodoreId === "remote-1" && m.connectionKind === "remote")).toBe(true);

    // Toggling remoteIndicatorEnabled off immediately clears the idle remote marker.
    runtime.setBehaviorPreferences({
      ...runtime.getPerfStats().behaviorPreferences!,
      remoteIndicatorEnabled: false,
    });
    expect(observedMarkers.at(-1)?.length ?? 0).toBe(0);

    // P3: pinned actor dragged retains pinned: true in onActorPositionChange.
    const actor = runtime.getPerfStats().actors[0]!;
    expect(runtime.setActorPinned(actor.actorKey!, true)).toBe(true);
    runtime.handlePointerDown(actor.hitX, actor.hitY, 1);
    runtime.handlePointerMove(actor.hitX + 40, actor.hitY - 20, 1);
    runtime.handlePointerUp(actor.hitX + 40, actor.hitY - 20, 1);
    expect(savedChanges.at(-1)?.pinned).toBe(true);

    // P1: setPaused(true) stops rAF/timers at 0Hz.
    runtime.setPaused(true);
    expect(runtime.getPerfStats().renderState).toBe("hidden-stopped");
    expect(runtime.getPerfStats().targetFps).toBe(0);
    expect(clock.pendingRafCount()).toBe(0);

    runtime.dispose();
  });

  it("enforces Phase 6 contracts: 20Hz calm pacing, submenu local flip, V1 silent command reactions, V2 ultrawide rendezvous & compileAsync (P1, P2, P3, V1, V2)", async () => {
    // 1. P1: 20Hz (50ms) calm tier alignment
    expect(COMPANION_CALM_TARGET_FPS).toBe(20);
    expect(COMPANION_CALM_FRAME_INTERVAL_MS).toBe(50);

    // 2. P2: Submenu single stage-local coordinate flip (no main menu overlap on left or right edge)
    const rightSideSub = computeSubmenuPosition({
      menuLeft: 120,
      menuTop: 100,
      menuWidth: 244,
      triggerTop: 180,
      submenuWidth: 248,
      submenuHeight: 250,
      stageWidth: 1440,
      stageHeight: 900,
    });
    expect(rightSideSub.leftPx).toBe(120 + 244 + 4);

    const flippedLeftSub = computeSubmenuPosition({
      menuLeft: 1180,
      menuTop: 100,
      menuWidth: 244,
      triggerTop: 180,
      submenuWidth: 248,
      submenuHeight: 250,
      stageWidth: 1440,
      stageHeight: 900,
    });
    expect(flippedLeftSub.leftPx).toBe(1180 - 248 - 4);
    expect(flippedLeftSub.leftPx + 248).toBeLessThanOrEqual(1180);

    // 3. V1 + V2 compileAsync + P2 batteryStillActive on runtime perf stats
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    let resolvePrewarm!: (ok: boolean) => void;
    const adapterWithPrewarm: CompanionSceneRendererAdapter = {
      ...adapter,
      prewarmAsync: () => new Promise<boolean>((resolve) => { resolvePrewarm = resolve; }),
    };

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
      visible: true,
      batteryStillActive: true,
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000, reducedMotion: false },
      createRendererAdapter: () => adapterWithPrewarm,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
    });

    const baseSpec = makeActorSpec({ commodoreId: "cmd-v1", name: "유리" });
    runtime.syncActors([baseSpec]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().batteryStillActive).toBe(true);
    expect(runtime.getPerfStats().compileAsyncDone).toBe(false);

    resolvePrewarm(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(runtime.getPerfStats().compileAsyncDone).toBe(true);

    // V1: lastCommandReaction plays 1-shot cheer (1.6s) in 20Hz calm-motion (no 60fps spike)
    runtime.syncActors([
      {
        ...baseSpec,
        lastCommandReaction: { kind: "cheer", seq: 1, at: Date.now() },
      },
    ]);
    clock.flushRaf(16);
    const reactionStats = runtime.getPerfStats();
    expect(reactionStats.renderState).toBe("calm-motion");
    expect(reactionStats.targetFps).toBe(COMPANION_CALM_TARGET_FPS);
    expect(reactionStats.actors[0]?.reactionKind).toBe("cheer");

    // Advances past 1.6s cheer duration and clears reactionKind
    for (let i = 0; i < 36; i += 1) {
      clock.advanceTimers(COMPANION_CALM_FRAME_INTERVAL_MS);
      clock.flushRaf(0);
    }
    expect(runtime.getPerfStats().actors[0]?.reactionKind).toBeNull();

    // Disabled when commandReactionsEnabled === false
    runtime.setBehaviorPreferences({
      ...runtime.getPerfStats().behaviorPreferences!,
      commandReactionsEnabled: false,
    });
    runtime.syncActors([
      {
        ...baseSpec,
        state: "running",
        activity: "run",
      },
    ]);
    clock.flushRaf(16);
    // V1: state -> done with commandReactionsEnabled === false must not bypass into 60fps jump or cheer
    runtime.syncActors([
      {
        ...baseSpec,
        state: "done",
        activity: null,
        lastCommandReaction: { kind: "clap", seq: 2, at: Date.now() },
      },
    ]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().actors[0]?.reactionKind).toBeNull();
    expect(runtime.getPerfStats().targetFps).not.toBe(60);
    expect(runtime.getPerfStats().actors[0]?.worldAnim).not.toBe("cheer");

    // V1: state -> done with commandReactionsEnabled === true (and simultaneous command reaction) stays 20Hz calm-motion
    runtime.setBehaviorPreferences({
      ...runtime.getPerfStats().behaviorPreferences!,
      commandReactionsEnabled: true,
    });
    runtime.syncActors([
      {
        ...baseSpec,
        state: "running",
        activity: "run",
      },
    ]);
    clock.flushRaf(16);
    runtime.syncActors([
      {
        ...baseSpec,
        state: "done",
        activity: null,
        lastCommandReaction: { kind: "cheer", seq: 3, at: Date.now() },
      },
    ]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().renderState).toBe("calm-motion");
    expect(runtime.getPerfStats().targetFps).toBe(COMPANION_CALM_TARGET_FPS);
    expect(runtime.getPerfStats().actors[0]?.reactionKind).toBe("cheer");

    // Disabled when motionMode === "still"
    runtime.setBehaviorPreferences({
      ...runtime.getPerfStats().behaviorPreferences!,
      commandReactionsEnabled: true,
      motionMode: "still",
    });
    runtime.syncActors([
      {
        ...baseSpec,
        lastCommandReaction: { kind: "wave", seq: 4, at: Date.now() },
      },
    ]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().actors[0]?.reactionKind).toBeNull();
    runtime.dispose();

    // 4. V2: Ultrawide (3200x900) 4-actor rendezvous reaches actual pair interaction within 43.8s at calm 20Hz speed
    let seed = 77;
    const rng = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const wideSim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 3200, height: 900, scaleFactor: 1 },
      {
        behaviorPreferences: {
          ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
          motionMode: "calm",
          roamRange: "edge-band",
          interactionsEnabled: true,
        },
        random: rng,
      },
    );
    wideSim.syncActors([
      makeActorSpec({ commodoreId: "w1", name: "하나" }),
      makeActorSpec({ commodoreId: "w2", name: "둘" }),
      makeActorSpec({ commodoreId: "w3", name: "셋" }),
      makeActorSpec({ commodoreId: "w4", name: "넷" }),
    ]);
    for (let step = 0; step < 876; step += 1) {
      wideSim.step(0.05); // 43.8s simulated calm stroll on 3200x900
      expect(wideSim.hasHighRateMotion()).toBe(false);
    }
    expect(wideSim.getPairInteractionCount()).toBeGreaterThanOrEqual(1);

    // 5. V2: 18-actor calm stroll rotates fairly without starving actors, keeping <=3 concurrent strollers, 20Hz pacing, and 0 overlaps (+2px)
    let seed18 = 12345;
    const rng18 = (): number => {
      seed18 = (seed18 * 1664525 + 1013904223) >>> 0;
      return seed18 / 0x100000000;
    };
    const crowdSim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 },
      {
        behaviorPreferences: {
          ...DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
          motionMode: "calm",
          roamRange: "edge-band",
          interactionsEnabled: true,
        },
        random: rng18,
      },
    );
    crowdSim.syncActors(
      Array.from({ length: 18 }, (_, idx) => makeActorSpec({ commodoreId: `c-${idx + 1}`, name: `사령관${idx + 1}` })),
    );
    const initialPos = new Map(crowdSim.getActorPoses().map((p) => [p.actorKey, { x: p.x, y: p.y }]));
    const movedActors = new Set<string>();
    const minNonOverlapDist = crowdSim.getSafeBounds().actorSizePx + 2;
    let maxMovingSeen = 0;
    for (let step = 0; step < 900; step += 1) {
      crowdSim.step(0.05); // 45s simulated calm stroll
      expect(crowdSim.hasHighRateMotion()).toBe(false);
      const poses = crowdSim.getActorPoses();
      const movingNow = poses.filter((p) => p.moving).length;
      if (movingNow > maxMovingSeen) maxMovingSeen = movingNow;
      for (let i = 0; i < poses.length; i += 1) {
        const a = poses[i]!;
        const start = initialPos.get(a.actorKey)!;
        if (Math.hypot(a.x - start.x, a.y - start.y) > 4) {
          movedActors.add(a.actorKey);
        }
        for (let j = i + 1; j < poses.length; j += 1) {
          const b = poses[j]!;
          expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(minNonOverlapDist - 0.5);
        }
      }
    }
    expect(maxMovingSeen).toBeLessThanOrEqual(3);
    expect(movedActors.size).toBeGreaterThanOrEqual(16);
  });

  it("prunes lastCommandReactionByCommodoreId on SSE remove and list refresh (M12)", async () => {
    const encoder = new TextEncoder();
    let pushSse: ((chunk: string) => void) | null = null;
    const makeRow = (commodoreId: string): ConsoleCommodoreSummary => ({
      commodoreId,
      alias: commodoreId,
      label: commodoreId,
      theaters: [],
      active: true,
      run: { phase: "idle", totals: EMPTY_RUN_TOTALS },
    });
    let currentCommodores: ConsoleCommodoreSummary[] = [makeRow("cmd-a"), makeRow("cmd-b")];

    const transport: CompanionHostTransport = {
      async request(_connId: string, contractPath: string) {
        if (contractPath === COMMODORE_ROUTES.list) {
          return new Response(JSON.stringify({ commodores: currentCommodores, order: currentCommodores.map((c) => c.commodoreId) }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === AVATARS_API_PATH) {
          return new Response(JSON.stringify({ avatars: {} }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === `/api/v1/${APPROVAL_LIST_ROUTE}`) {
          return new Response(JSON.stringify({ requests: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/commodore/state") {
          return new Response(JSON.stringify({ asks: { open: 0 }, state: { alias: "", description: { text: "", rev: 0, updatedAt: 0 }, asks: [] } }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/objectives/state") {
          return new Response(JSON.stringify({ objectives: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      },
      async openEventsSocket() {
        const fake = createFakeCompanionEventsSocket();
        pushSse = fake.push;
        return fake.socket;
      },
    };

    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      connections: [{ id: "home-1", kind: "home", label: "Home" }],
      transport,
      locale: "ko",
    });

    await vi.waitFor(() => {
      expect(source.getActors()).toHaveLength(2);
      expect(pushSse).not.toBeNull();
    });

    // Trigger wave command reactions on both commodores.
    pushSse!(`event: ${COMMODORE_CHANNEL}\ndata: ${JSON.stringify({ op: "run", commodoreId: "cmd-a", run: { phase: "turn", totals: EMPTY_RUN_TOTALS } })}\n\n`);
    pushSse!(`event: ${COMMODORE_CHANNEL}\ndata: ${JSON.stringify({ op: "run", commodoreId: "cmd-b", run: { phase: "turn", totals: EMPTY_RUN_TOTALS } })}\n\n`);
    await vi.waitFor(() => {
      expect(source.getActors().find((a) => a.commodoreId === "cmd-a")?.lastCommandReaction?.kind).toBe("wave");
      expect(source.getActors().find((a) => a.commodoreId === "cmd-b")?.lastCommandReaction?.kind).toBe("wave");
    });

    // Remove cmd-a via SSE removed event, and drop cmd-b via list refresh without SSE remove.
    currentCommodores = [];
    pushSse!(`event: ${COMMODORE_CHANNEL}\ndata: ${JSON.stringify({ op: "removed", commodoreId: "cmd-a", theaterIds: [] })}\n\n`);
    await vi.waitFor(() => expect(source.getActors()).toHaveLength(1));
    source.refreshNow();
    await vi.waitFor(() => expect(source.getActors()).toHaveLength(0));

    // Reintroduce both IDs — evicted reactions must not resurface.
    currentCommodores = [makeRow("cmd-a"), makeRow("cmd-b")];
    source.refreshNow();
    await vi.waitFor(() => {
      const actors = source.getActors();
      expect(actors).toHaveLength(2);
      expect(actors.find((a) => a.commodoreId === "cmd-a")?.lastCommandReaction).toBeUndefined();
      expect(actors.find((a) => a.commodoreId === "cmd-b")?.lastCommandReaction).toBeUndefined();
    });

    source.dispose();
  });

  it("isolates per-bucket weatherMode and giftHat across home and remote connections and applies live the-world/commodore events", async () => {
    const socketsByConn = new Map<string, (chunk: string) => void>();

    const transport: CompanionHostTransport = {
      async request(connectionId, contractPath, init) {
        if (contractPath === THE_WORLD_STATE_PATH) {
          if (connectionId === "home-1") {
            return new Response(JSON.stringify({
              state: { version: THE_WORLD_STATE_VERSION, weatherMode: "snow", updatedAt: 100 },
              persisted: true,
              updatedAt: 100,
            }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
          // Remote server error must safely fall back to "clear" without affecting home.
          return new Response("error", { status: 500 });
        }
        if (contractPath === COMMODORE_ROUTES.list) {
          if (connectionId === "home-1") {
            const list: ConsoleCommodoreSummary[] = [
              {
                commodoreId: "cmd-shared",
                alias: "Home Shared",
                label: "Home Shared",
                theaters: [],
                active: true,
                run: { phase: "idle", totals: EMPTY_RUN_TOTALS },
                world: { giftHat: "crown" },
              },
              {
                commodoreId: "cmd-plain",
                alias: "Home Plain",
                label: "Home Plain",
                theaters: [],
                active: true,
                run: { phase: "idle", totals: EMPTY_RUN_TOTALS },
              },
            ];
            return new Response(JSON.stringify({ commodores: list, order: ["cmd-shared", "cmd-plain"] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          const remoteList: ConsoleCommodoreSummary[] = [
            {
              commodoreId: "cmd-shared",
              alias: "Remote Shared",
              label: "Remote Shared",
              theaters: [],
              active: true,
              run: { phase: "idle", totals: EMPTY_RUN_TOTALS },
            },
          ];
          return new Response(JSON.stringify({ commodores: remoteList, order: ["cmd-shared"] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/commodore/state") {
          const body = typeof init?.body === "string" ? JSON.parse(init.body) as { commodoreId?: string } : {};
          const world = connectionId === "remote-1" && body.commodoreId === "cmd-shared"
            ? { giftHat: "explorer" as const }
            : undefined;
          return new Response(JSON.stringify({
            asks: { open: 0 },
            state: {
              alias: "",
              description: { text: "", rev: 0, updatedAt: 0 },
              asks: [],
              ...(world ? { world } : {}),
            },
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (contractPath === "/api/v1/objectives/state") {
          return new Response(JSON.stringify({ objectives: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (contractPath === AVATARS_API_PATH) {
          return new Response(JSON.stringify({ avatars: {} }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (contractPath === `/api/v1/${APPROVAL_LIST_ROUTE}`) {
          return new Response(JSON.stringify({ requests: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ avatarFuzz: DEFAULT_AVATAR_FUZZ }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      async openEventsSocket(connectionId) {
        const fake = createFakeCompanionEventsSocket();
        socketsByConn.set(connectionId, fake.push);
        return fake.socket;
      },
    };

    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      connections: [
        { id: "home-1", kind: "home", label: "Home" },
        { id: "remote-1", kind: "remote", label: "Remote" },
      ],
      transport,
      locale: "ko",
    });

    await vi.waitFor(() => {
      const actors = source.getActors();
      const homeShared = actors.find((a) => a.connectionId === "home-1" && a.commodoreId === "cmd-shared");
      const homePlain = actors.find((a) => a.connectionId === "home-1" && a.commodoreId === "cmd-plain");
      const remoteShared = actors.find((a) => a.connectionId === "remote-1" && a.commodoreId === "cmd-shared");
      expect(homeShared?.hat).toBe("crown");
      expect(homeShared?.weatherMode).toBe("snow");
      expect(homePlain?.hat).toBeNull();
      expect(homePlain?.weatherMode).toBe("snow");
      expect(remoteShared?.hat).toBe("explorer");
      expect(remoteShared?.weatherMode).toBe("clear");
      expect(socketsByConn.has("home-1")).toBe(true);
      expect(socketsByConn.has("remote-1")).toBe(true);
    });

    // Live the-world event on remote-1 changes only remote-1 weatherMode.
    socketsByConn.get("remote-1")!(
      `event: ${THE_WORLD_CHANNEL}\ndata: ${JSON.stringify({
        op: "state",
        state: { version: THE_WORLD_STATE_VERSION, weatherMode: "snow", updatedAt: 200 },
        persisted: true,
        updatedAt: 200,
      })}\n\n`,
    );
    await vi.waitFor(() => {
      const actors = source.getActors();
      expect(actors.find((a) => a.connectionId === "remote-1")?.weatherMode).toBe("snow");
      expect(actors.find((a) => a.connectionId === "home-1")?.weatherMode).toBe("snow");
    });

    // Live commodore world event on home-1 clears home-1 cmd-shared giftHat without touching remote-1 cmd-shared.
    socketsByConn.get("home-1")!(
      `event: ${COMMODORE_CHANNEL}\ndata: ${JSON.stringify({
        op: "state",
        commodoreId: "cmd-shared",
        theaterIds: [],
        change: "world",
        state: {
          alias: "Home Shared",
          description: { text: "", rev: 0, updatedAt: 0 },
          asks: [],
          world: { giftHat: null },
        },
      })}\n\n`,
    );
    // Live the-world event on home-1 switches only home-1 back to "clear".
    socketsByConn.get("home-1")!(
      `event: ${THE_WORLD_CHANNEL}\ndata: ${JSON.stringify({
        op: "state",
        state: { version: THE_WORLD_STATE_VERSION, weatherMode: "clear", updatedAt: 300 },
        persisted: true,
        updatedAt: 300,
      })}\n\n`,
    );
    await vi.waitFor(() => {
      const actors = source.getActors();
      const homeShared = actors.find((a) => a.connectionId === "home-1" && a.commodoreId === "cmd-shared");
      const remoteShared = actors.find((a) => a.connectionId === "remote-1" && a.commodoreId === "cmd-shared");
      expect(homeShared?.hat).toBeNull();
      expect(homeShared?.weatherMode).toBe("clear");
      expect(remoteShared?.hat).toBe("explorer");
      expect(remoteShared?.weatherMode).toBe("snow");
    });

    source.dispose();
  });

  it("computes overlay marker hasHat clearance for snow Santa hats and preserves gift-hat priority across weather transitions", () => {
    const clock = createFakeClock();
    const { adapter } = createMockRendererAdapter();
    const observedMarkers: Array<readonly CompanionOverlayMarker[]> = [];

    const runtime = createCompanion3dRuntime({
      canvas: makeFakeCanvas(),
      workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      visible: true,
      initialRoamDelayMs: 60_000,
      roamConfig: { restMinMs: 60_000, restMaxMs: 60_000 },
      createRendererAdapter: () => adapter,
      requestAnimationFrameImpl: clock.requestAnimationFrameImpl,
      cancelAnimationFrameImpl: clock.cancelAnimationFrameImpl,
      setTimeoutImpl: clock.setTimeoutImpl,
      clearTimeoutImpl: clock.clearTimeoutImpl,
      nowImpl: clock.nowImpl,
      exposeWindowPerf: false,
      onOverlayMarkersChange: (markers) => observedMarkers.push(markers),
    });

    runtime.syncActors([
      makeActorSpec({ commodoreId: "cmd-santa", name: "산타", hat: null, weatherMode: "snow", needsAttention: true, askCount: 1 }),
      makeActorSpec({ commodoreId: "cmd-gift", name: "선물", hat: "crown", weatherMode: "snow", needsAttention: true, askCount: 1 }),
      makeActorSpec({ commodoreId: "cmd-none", name: "벗김", hat: "none", weatherMode: "snow", needsAttention: true, askCount: 1 }),
      makeActorSpec({ commodoreId: "cmd-clear", name: "맑음", hat: null, weatherMode: "clear", needsAttention: true, askCount: 1 }),
    ]);

    clock.flushRaf(16);
    const snowMarkers = observedMarkers.at(-1) ?? [];
    expect(snowMarkers.find((m) => m.commodoreId === "cmd-santa")?.hasHat).toBe(true);
    expect(snowMarkers.find((m) => m.commodoreId === "cmd-gift")?.hasHat).toBe(true);
    expect(snowMarkers.find((m) => m.commodoreId === "cmd-none")?.hasHat).toBe(false);
    expect(snowMarkers.find((m) => m.commodoreId === "cmd-clear")?.hasHat).toBe(false);
    expect(runtime.getPerfStats().actors.find((a) => a.commodoreId === "cmd-gift")?.hat).toBe("crown");

    // Transition cmd-santa from snow -> clear: must immediately dirty, re-render, and drop hasHat to false.
    runtime.syncActors([
      makeActorSpec({ commodoreId: "cmd-santa", name: "산타", hat: null, weatherMode: "clear", needsAttention: true, askCount: 1 }),
      makeActorSpec({ commodoreId: "cmd-gift", name: "선물", hat: "crown", weatherMode: "clear", needsAttention: true, askCount: 1 }),
      makeActorSpec({ commodoreId: "cmd-none", name: "벗김", hat: "none", weatherMode: "clear", needsAttention: true, askCount: 1 }),
      makeActorSpec({ commodoreId: "cmd-clear", name: "맑음", hat: null, weatherMode: "snow", needsAttention: true, askCount: 1 }),
    ]);

    clock.flushRaf(32);
    const toggledMarkers = observedMarkers.at(-1) ?? [];
    expect(toggledMarkers.find((m) => m.commodoreId === "cmd-santa")?.hasHat).toBe(false);
    expect(toggledMarkers.find((m) => m.commodoreId === "cmd-gift")?.hasHat).toBe(true);
    expect(toggledMarkers.find((m) => m.commodoreId === "cmd-none")?.hasHat).toBe(false);
    expect(toggledMarkers.find((m) => m.commodoreId === "cmd-clear")?.hasHat).toBe(true);

    runtime.dispose();
  });
});
