import { describe, expect, it, vi } from "vitest";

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

import {
  ACTOR_CONVERSING_BLUSH,
  resolveActorEmotePreset,
  resolveActorPresentation,
  resolveActorStateTransitionReaction,
} from "../../the-world/client/engine/actor-presentation-policy.js";
import { buildWorldActorRigSignature } from "../../the-world/shared/world-actor-identity.js";
import {
  createCompanion3dRuntime,
  createCompanionCommodoreSource,
  createCompanionRoamSimulation,
  getCompanionT,
  type CompanionActorPoseState,
  type CompanionActorProjection,
  type CompanionActorSelection,
  type CompanionActorSpec,
  type CompanionHostTransport,
  type CompanionSceneRendererAdapter,
  type CompanionWorkArea,
} from "../client/index.js";

function makeActorSpec(overrides: Partial<CompanionActorSpec> = {}): CompanionActorSpec {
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

  const flushRaf = (stepMs = 16): number => {
    nowMs += stepMs;
    const pending = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of pending) {
      cb(nowMs);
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

function createMockRendererAdapter(): {
  readonly adapter: CompanionSceneRendererAdapter;
  readonly renderCalls: number[];
  readonly renderedFuzzes: number[];
  readonly renderedPoses: Array<readonly CompanionActorPoseState[]>;
  readonly disposeSpy: ReturnType<typeof vi.fn>;
} {
  const renderCalls: number[] = [];
  const renderedFuzzes: number[] = [];
  const renderedPoses: Array<readonly CompanionActorPoseState[]> = [];
  const disposeSpy = vi.fn();
  const adapter: CompanionSceneRendererAdapter = {
    resize: vi.fn(),
    render(poses, context) {
      renderCalls.push(poses.length);
      renderedFuzzes.push(context.fuzz);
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
  return { adapter, renderCalls, renderedFuzzes, renderedPoses, disposeSpy };
}

describe("desktop companion 3D actors", () => {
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

    // SSE run 이벤트 수신 시 즉시 running + activity(edit)로 반영된다.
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
            intel: [],
            sources: [],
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
            intel: [],
            sources: [],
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

  it("renders during movement/state changes and stops rAF completely when idle or hidden", () => {
    const clock = createFakeClock();
    const { adapter, disposeSpy } = createMockRendererAdapter();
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

    // 초기 동기화: 1프레임 그린 뒤 정지(idle-stopped), rAF 중단.
    runtime.syncActors([makeActorSpec({ commodoreId: "cmd-power", name: "몽이", baseId: 1, quaker: null, shape: "bang", tone: "cerulean" })]);
    clock.flushRaf(16);
    expect(runtime.getPerfStats().framesRendered).toBe(1);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(runtime.getPerfStats().renderState).toBe("idle-stopped");
    expect(clock.pendingRafCount()).toBe(0);

    // 정지 구간 동안 추가 rAF나 렌더가 0회다.
    expect(clock.flushRaf(16)).toBe(0);
    expect(runtime.getPerfStats().framesRendered).toBe(1);

    // 초기 배회 지연(500ms)이 지나면 이동 시작 → rAF 활성 + 프레임 증가.
    clock.advanceTimers(500);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    const framesBeforeRoam = runtime.getPerfStats().framesRendered;
    clock.flushRaf(50);
    expect(runtime.getPerfStats().renderState).toBe("moving");
    expect(runtime.getPerfStats().framesRendered).toBeGreaterThan(framesBeforeRoam);

    // 목적지 도착 및 짧은 정면 정렬 후 연속 rAF 루프가 완전히 멈춘다.
    let guard = 0;
    while (runtime.getPerfStats().rafActive && guard < 120) {
      clock.flushRaf(50);
      guard += 1;
    }
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(runtime.getPerfStats().renderState).toBe("idle-stopped");
    const framesAtRest = runtime.getPerfStats().framesRendered;
    expect(clock.pendingRafCount()).toBe(0);

    // 휴식 시간(5s 미만) 동안 연속 렌더링 0회 유지.
    clock.advanceTimers(2_000);
    expect(clock.flushRaf(16)).toBe(0);
    expect(runtime.getPerfStats().framesRendered).toBe(framesAtRest);

    // 상태 변화(idle -> running) 이벤트가 오면 즉시 깨어나 전환을 그린 뒤 다시 멈춘다.
    runtime.syncActors([
      makeActorSpec({
        commodoreId: "cmd-power",
        name: "몽이",
        baseId: 1,
        quaker: null,
        shape: "bang",
        tone: "cerulean",
        state: "running",
        activity: "think",
      }),
    ]);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    let transGuard = 0;
    while (runtime.getPerfStats().rafActive && transGuard < 40) {
      clock.flushRaf(50);
      transGuard += 1;
    }
    expect(runtime.getPerfStats().framesRendered).toBeGreaterThan(framesAtRest);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(runtime.getPerfStats().renderState).toBe("idle-stopped");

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

    runtime.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it("delegates poses, reactions, conversing override, and hop lift directly to shared actor presentation policy", () => {
    const sim = createCompanionRoamSimulation(
      { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      { settleDurationSec: 0.15 },
    );

    const baseSpec = makeActorSpec({ commodoreId: "cmd-policy", name: "보리", state: "idle" });
    sim.syncActors([baseSpec]);

    const expectPoseMatchesPolicy = (
      pose: CompanionActorPoseState,
      expected: ReturnType<typeof resolveActorPresentation>,
    ): void => {
      expect({
        worldAnim: pose.worldAnim,
        expression: pose.expression,
        blush: pose.blush,
        animPhase: pose.animPhase,
        working: pose.working,
        attentionBeckon: pose.attentionBeckon,
      }).toEqual(expected);
    };

    // 1. 유휴 상태는 공용 정책과 정확히 일치하며 리프트/점프 속도가 0이다.
    const idlePose = sim.getActorPoses()[0]!;
    expectPoseMatchesPolicy(idlePose, resolveActorPresentation({ state: "idle", activity: null, workStep: null, needsAttention: false }));
    expect(idlePose.liftY).toBe(0);
    expect(idlePose.jumpVel).toBe(0);
    expect(sim.needsAnimationFrame()).toBe(false);

    // 2. workStep(edit) 변경 시 작업 포즈와 pose-refresh 타이머가 공용 정책으로 반영되고 만료 후 정지한다.
    const workSpec = makeActorSpec({
      commodoreId: "cmd-policy",
      state: "running",
      activity: "run",
      workStep: "edit",
    });
    expect(sim.syncActors([workSpec])).toBe(true);
    expectPoseMatchesPolicy(
      sim.getActorPoses()[0]!,
      resolveActorPresentation({ state: "running", activity: "run", workStep: "edit", needsAttention: false }),
    );
    expect(sim.needsAnimationFrame()).toBe(true);
    for (let i = 0; i < 10; i += 1) sim.step(0.05);
    expect(sim.needsAnimationFrame()).toBe(false);

    // 3. needsAttention 진입 시 surprised + hopBoost 리액션 후 attentionBeckon(wave/surprised)으로 안착한다.
    const attentionSpec = makeActorSpec({
      commodoreId: "cmd-policy",
      state: "decision",
      activity: null,
      workStep: null,
      needsAttention: true,
      askCount: 1,
    });
    const attentionReaction = resolveActorStateTransitionReaction(workSpec, attentionSpec);
    expect(attentionReaction?.kind).toBe("surprised");
    expect(sim.syncActors([attentionSpec])).toBe(true);
    sim.step(0.05);
    const surprisedPose = sim.getActorPoses()[0]!;
    expectPoseMatchesPolicy(
      surprisedPose,
      resolveActorPresentation({
        state: "decision",
        activity: null,
        workStep: null,
        needsAttention: true,
        surprised: true,
        inAttentionRange: true,
      }),
    );
    expect(surprisedPose.liftY).toBeGreaterThan(0);
    expect(surprisedPose.jumpVel).not.toBe(0);

    for (let i = 0; i < 20; i += 1) sim.step(0.05);
    const beckonPose = sim.getActorPoses()[0]!;
    expectPoseMatchesPolicy(
      beckonPose,
      resolveActorPresentation({
        state: "decision",
        activity: null,
        workStep: null,
        needsAttention: true,
        inAttentionRange: true,
      }),
    );
    expect(beckonPose.liftY).toBe(0);
    expect(beckonPose.jumpVel).toBe(0);
    expect(sim.needsAnimationFrame()).toBe(false);

    // 4. done 전이는 공용 cheer 이모트 + hopBoost를 재생한 뒤 0으로 완전 종료한다.
    const doneSpec = makeActorSpec({ commodoreId: "cmd-policy", state: "done" });
    expect(sim.syncActors([doneSpec])).toBe(true);
    sim.step(0.05);
    expect(sim.getActorPoses()[0]?.worldAnim).toBe("cheer");
    expect(sim.getActorPoses()[0]?.liftY).toBeGreaterThan(0);
    for (let i = 0; i < 30; i += 1) sim.step(0.05);
    expect(sim.getActorPoses()[0]?.liftY).toBe(0);
    expect(sim.getActorPoses()[0]?.jumpVel).toBe(0);
    expect(sim.needsAnimationFrame()).toBe(false);

    // 5. 선택(대화 열림) 시 공용 greet 프리셋(wave + hopBoost) 후 conversing(talk/happy/blush)으로 안착한다.
    const greet = resolveActorEmotePreset("greet");
    expect(sim.setSelectedCommodore("cmd-policy")).toBe(true);
    sim.step(0.05);
    const greetingPose = sim.getActorPoses()[0]!;
    expect(greetingPose.worldAnim).toBe(greet.kind);
    expect(greetingPose.expression).toBe("happy");
    expect(greetingPose.liftY).toBeGreaterThan(0);
    for (let i = 0; i < 45; i += 1) sim.step(0.05);
    const conversingPose = sim.getActorPoses()[0]!;
    expectPoseMatchesPolicy(
      conversingPose,
      resolveActorPresentation({
        state: "done",
        activity: null,
        workStep: null,
        needsAttention: false,
        focused: true,
        conversing: true,
        inAttentionRange: true,
      }),
    );
    expect(conversingPose.worldAnim).toBe("talk");
    expect(conversingPose.blush).toBe(ACTOR_CONVERSING_BLUSH);
    expect(conversingPose.liftY).toBe(0);
    expect(conversingPose.jumpVel).toBe(0);
    expect(sim.needsAnimationFrame()).toBe(false);

    // 6. 선택 해제 시 비대화 포즈로 복귀하고 모자 변경(null vs "none" vs "crown")을 구분해 감지한다.
    expect(sim.setSelectedCommodore(null)).toBe(true);
    for (let i = 0; i < 10; i += 1) sim.step(0.05);
    expect(sim.getActorPoses()[0]?.worldAnim).toBe("idle");
    expect(sim.needsAnimationFrame()).toBe(false);
    expect(sim.syncActors([makeActorSpec({ commodoreId: "cmd-policy", state: "done", hat: "none" })])).toBe(true);
    expect(sim.syncActors([makeActorSpec({ commodoreId: "cmd-policy", state: "done", hat: "crown" })])).toBe(true);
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
    expect(runtime.getPerfStats().rafActive).toBe(false);

    // 전역 avatarFuzz 변경 시 정확히 1프레임만 다시 그리고 rAF는 즉시 중단한다.
    runtime.setFuzz(0.6);
    expect(runtime.getPerfStats().rafActive).toBe(true);
    clock.flushRaf(16);
    expect(renderedFuzzes).toEqual([DEFAULT_AVATAR_FUZZ, 0.6]);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(runtime.getPerfStats().renderState).toBe("idle-stopped");

    // 동일 fuzz 재설정 시 중복 렌더를 예약하지 않는다.
    runtime.setFuzz(0.6);
    expect(runtime.getPerfStats().rafActive).toBe(false);
    expect(clock.flushRaf(16)).toBe(0);

    // hat: null -> "none" -> "crown" 전이를 구분해 1프레임씩 반영하고 유휴 rAF를 멈춘다.
    runtime.syncActors([specNoneHat]);
    clock.flushRaf(16);
    expect(renderedPoses.at(-1)?.[0]?.spec.hat).toBe("none");
    expect(runtime.getPerfStats().rafActive).toBe(false);

    runtime.syncActors([specCrownHat]);
    clock.flushRaf(16);
    expect(renderedPoses.at(-1)?.[0]?.spec.hat).toBe("crown");
    expect(runtime.getPerfStats().rafActive).toBe(false);

    runtime.dispose();
  });
});
