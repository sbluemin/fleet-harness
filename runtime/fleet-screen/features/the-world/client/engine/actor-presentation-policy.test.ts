import { Scene, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import type { WorldActorSpec } from "../../shared/world-types.js";
import {
  ACTOR_CONVERSING_BLUSH,
  advanceActorHopBoost,
  advanceActorReactionTimers,
  applyActorConversingOverride,
  computeActorLift,
  createActorReactionTimers,
  hasActiveActorReactionTimers,
  mapActorWorkToAnim,
  resolveActorEmotePreset,
  resolveActorPresentation,
  resolveActorStateTransitionReaction,
  triggerActorEmoteTimers,
  WORLD_ATTENTION_BECKON_RANGE,
} from "./actor-presentation-policy.js";
import { createChoreographyDirector } from "./choreography-director.js";

function makeWorldActorSpec(overrides: Partial<WorldActorSpec> = {}): WorldActorSpec {
  const spec: WorldActorSpec & { readonly hat: null } = {
    id: overrides.id ?? "commodore:cmd-1",
    role: overrides.role ?? "commodore",
    name: overrides.name ?? "보리",
    subtitle: overrides.subtitle ?? "사령관",
    zoneId: overrides.zoneId ?? "village:cmd-1",
    homeX: overrides.homeX ?? 10,
    homeZ: overrides.homeZ ?? 10,
    baseId: overrides.baseId ?? 17,
    shape: overrides.shape ?? "egg",
    tone: overrides.tone ?? "crimson",
    quaker: overrides.quaker === undefined ? "bori" : overrides.quaker,
    hat: null,
    state: overrides.state ?? "idle",
    activity: overrides.activity === undefined ? null : overrides.activity,
    workStep: overrides.workStep === undefined ? null : overrides.workStep,
    needsAttention: overrides.needsAttention ?? false,
    commodoreId: overrides.commodoreId ?? "cmd-1",
    summaryLines: overrides.summaryLines ?? [],
  };
  return spec;
}

describe("actor-presentation-policy", () => {
  it("resolves priority ladder, work mapping, and conversing override consistently", () => {
    expect(mapActorWorkToAnim("write", null)).toBe("work-edit");
    expect(mapActorWorkToAnim(null, "edit")).toBe("work-edit");
    expect(mapActorWorkToAnim("search", null)).toBe("work-read");
    expect(mapActorWorkToAnim(null, "think")).toBe("work-think");
    expect(mapActorWorkToAnim(null, "delegate")).toBe("work-run");

    // 1. celebration/photoPose > emote > surprised > shaking > moving > attention > talk > working > sleeping > idle
    expect(
      resolveActorPresentation({
        state: "running",
        activity: "edit",
        celebrating: true,
        emoteKind: "wave",
        emoteRemainingSec: 1,
        emoteElapsedSec: 0.25,
        moving: true,
      }),
    ).toMatchObject({
      worldAnim: "cheer",
      expression: "happy",
      blush: 0.88,
      animPhase: 0.25,
    });

    expect(
      resolveActorPresentation({
        state: "running",
        activity: "edit",
        emoteKind: "spin",
        emoteRemainingSec: 0.8,
        emoteElapsedSec: 0.4,
        surprised: true,
        moving: true,
      }),
    ).toMatchObject({
      worldAnim: "spin",
      expression: "happy",
      blush: 0.92,
      animPhase: 0.4,
    });

    expect(
      resolveActorPresentation({
        state: "idle",
        moving: true,
        sprinting: true,
        needsAttention: true,
      }),
    ).toMatchObject({
      worldAnim: "sprint",
      expression: "focused",
      blush: 0.08,
      attentionBeckon: false,
    });

    expect(
      resolveActorPresentation({
        state: "decision",
        needsAttention: true,
      }),
    ).toMatchObject({
      worldAnim: "wave",
      expression: "surprised",
      blush: 0.44,
      attentionBeckon: true,
    });

    // 대화 포커스(conversing)는 유휴/작업 포즈를 talk/happy/최소 blush로 정렬하되, 활성 이모트·비행은 유지한다.
    expect(
      resolveActorPresentation({
        state: "running",
        activity: "think",
        focused: true,
        conversing: true,
      }),
    ).toMatchObject({
      worldAnim: "talk",
      expression: "happy",
      blush: ACTOR_CONVERSING_BLUSH,
      working: true,
    });

    expect(
      resolveActorPresentation({
        state: "idle",
        focused: true,
        conversing: true,
        emoteKind: "wave",
        emoteRemainingSec: 0.5,
        emoteElapsedSec: 0.2,
      }),
    ).toMatchObject({
      worldAnim: "wave",
      expression: "happy",
      blush: 0.8,
      animPhase: 0.2,
    });

    expect(
      applyActorConversingOverride(
        { worldAnim: "fly", expression: "normal", blush: 0.2 },
        true,
      ),
    ).toEqual({
      worldAnim: "fly",
      expression: "normal",
      blush: ACTOR_CONVERSING_BLUSH,
    });
  });

  it("terminates reaction timers and hop lift cleanly at zero for idle power-saving", () => {
    const doneReaction = resolveActorStateTransitionReaction(
      { state: "running", activity: "edit", needsAttention: false },
      { state: "done", activity: null, needsAttention: false },
    );
    expect(doneReaction).toEqual({
      kind: "emote",
      emote: "cheer",
      durationSec: 1.2,
      hopBoost: 1.35,
    });

    const attentionReaction = resolveActorStateTransitionReaction(
      { state: "idle", activity: null, needsAttention: false },
      { state: "decision", activity: null, needsAttention: true },
    );
    expect(attentionReaction).toEqual({
      kind: "surprised",
      durationSec: 0.72,
      hopBoost: 0.92,
    });

    const timers = createActorReactionTimers();
    const greet = resolveActorEmotePreset("greet");
    triggerActorEmoteTimers(timers, greet.kind, greet.durationSec);
    let hopBoost = greet.hopBoost;

    expect(hasActiveActorReactionTimers(timers)).toBe(true);
    const activeLift = computeActorLift({
      moving: false,
      hopBoost,
      phaseSec: 0.15,
    });
    expect(activeLift.hopLift).toBeGreaterThan(0);

    // 유한 시간이 지나면 타이머와 hopBoost가 정확히 0으로 종료되어 rAF를 멈출 수 있다.
    for (let i = 0; i < 40; i += 1) {
      advanceActorReactionTimers(timers, 0.1);
      hopBoost = advanceActorHopBoost(hopBoost, 0.1);
    }
    expect(hasActiveActorReactionTimers(timers)).toBe(false);
    expect(timers.emoteKind).toBeNull();
    expect(timers.emoteElapsed).toBe(0);
    expect(hopBoost).toBe(0);

    const settledLift = computeActorLift({
      moving: false,
      hopBoost,
      phaseSec: 4.15,
    });
    expect(settledLift).toEqual({
      waddleLift: 0,
      hopLift: 0,
      totalLift: 0,
      jumpVel: 0,
    });
  });

  it("produces identical final rig poses in choreography-director and resolveActorPresentation for the same inputs", () => {
    const scene = new Scene();
    const director = createChoreographyDirector(scene);
    const nearPlayer = new Vector3(10, 0, 14);
    const farPlayer = new Vector3(10, 0, 10 + WORLD_ATTENTION_BECKON_RANGE + 5);
    const stayInPlace = (_cx: number, _cz: number, nx: number, nz: number) => ({ x: nx, z: nz });
    const actorId = "commodore:cmd-1";

    try {
      // 1. 유휴 → 포커스 → 대화 포커스(world-runtime의 applyActorConversingOverride 포함)
      director.syncActors([makeWorldActorSpec({ state: "idle", activity: null, needsAttention: false })]);
      director.update(0.05, 1.0, 0, nearPlayer, null, () => true, stayInPlace);
      const idleMotion = director.motions.get(actorId)!;
      const idleExpected = resolveActorPresentation({ state: "idle", activity: null, needsAttention: false });
      expect({
        worldAnim: idleMotion.worldAnim,
        expression: idleMotion.expression,
        blush: idleMotion.blush,
        animPhase: idleMotion.animPhase,
      }).toEqual({
        worldAnim: idleExpected.worldAnim,
        expression: idleExpected.expression,
        blush: idleExpected.blush,
        animPhase: idleExpected.animPhase,
      });

      director.update(0.05, 1.05, 0, nearPlayer, actorId, () => true, stayInPlace);
      const focusedAfterConversing = applyActorConversingOverride(
        { worldAnim: idleMotion.worldAnim, expression: idleMotion.expression, blush: idleMotion.blush },
        true,
      );
      const conversingExpected = resolveActorPresentation({
        state: "idle",
        activity: null,
        needsAttention: false,
        focused: true,
        conversing: true,
      });
      expect(focusedAfterConversing).toEqual({
        worldAnim: conversingExpected.worldAnim,
        expression: conversingExpected.expression,
        blush: conversingExpected.blush,
      });

      // 2. 작업 중(running + edit/think)
      director.syncActors([makeWorldActorSpec({ state: "running", activity: "edit", needsAttention: false })]);
      director.update(0.05, 1.1, 0, nearPlayer, null, () => true, stayInPlace);
      const workExpected = resolveActorPresentation({ state: "running", activity: "edit", needsAttention: false });
      expect({
        worldAnim: idleMotion.worldAnim,
        expression: idleMotion.expression,
        blush: idleMotion.blush,
      }).toEqual({
        worldAnim: workExpected.worldAnim,
        expression: workExpected.expression,
        blush: workExpected.blush,
      });

      // 3. 주의 필요(신규 진입 깜짝 반응 → 만료 후 근접 시 주의 끌기 wave / 원거리 시 idle)
      director.syncActors([makeWorldActorSpec({ state: "decision", activity: null, needsAttention: true })]);
      director.update(0.05, 1.15, 0, nearPlayer, null, () => true, stayInPlace);
      const surprisedExpected = resolveActorPresentation({
        state: "decision",
        activity: null,
        needsAttention: true,
        surprised: true,
      });
      expect({
        worldAnim: idleMotion.worldAnim,
        expression: idleMotion.expression,
        blush: idleMotion.blush,
      }).toEqual({
        worldAnim: surprisedExpected.worldAnim,
        expression: surprisedExpected.expression,
        blush: surprisedExpected.blush,
      });

      director.update(0.8, 1.95, 0, nearPlayer, null, () => true, stayInPlace);
      const beckonExpected = resolveActorPresentation({
        state: "decision",
        activity: null,
        needsAttention: true,
        inAttentionRange: true,
      });
      expect({
        worldAnim: idleMotion.worldAnim,
        expression: idleMotion.expression,
        blush: idleMotion.blush,
      }).toEqual({
        worldAnim: beckonExpected.worldAnim,
        expression: beckonExpected.expression,
        blush: beckonExpected.blush,
      });

      director.update(0.05, 2.0, 0, farPlayer, null, () => true, stayInPlace);
      const outOfRangeExpected = resolveActorPresentation({
        state: "decision",
        activity: null,
        needsAttention: true,
        inAttentionRange: false,
      });
      expect({
        worldAnim: idleMotion.worldAnim,
        expression: idleMotion.expression,
        blush: idleMotion.blush,
      }).toEqual({
        worldAnim: outOfRangeExpected.worldAnim,
        expression: outOfRangeExpected.expression,
        blush: outOfRangeExpected.blush,
      });

      // 4. 상태 전이(done → cheer 이모트) 및 이모트 프리셋(greet)
      director.syncActors([makeWorldActorSpec({ state: "done", activity: null, needsAttention: false })]);
      director.update(0.05, 2.05, 0, nearPlayer, null, () => true, stayInPlace);
      const doneExpected = resolveActorPresentation({
        state: "done",
        activity: null,
        needsAttention: false,
        emoteKind: "cheer",
        emoteRemainingSec: 1.15,
        emoteElapsedSec: 0.05,
      });
      expect({
        worldAnim: idleMotion.worldAnim,
        expression: idleMotion.expression,
        blush: idleMotion.blush,
        animPhase: idleMotion.animPhase,
      }).toEqual({
        worldAnim: doneExpected.worldAnim,
        expression: doneExpected.expression,
        blush: doneExpected.blush,
        animPhase: doneExpected.animPhase,
      });

      director.playEmote(actorId, "greet", nearPlayer);
      director.update(0.05, 2.1, 0, nearPlayer, actorId, () => true, stayInPlace);
      const greetAfterConversing = applyActorConversingOverride(
        { worldAnim: idleMotion.worldAnim, expression: idleMotion.expression, blush: idleMotion.blush },
        true,
      );
      const greetExpected = resolveActorPresentation({
        state: "done",
        activity: null,
        needsAttention: false,
        focused: true,
        conversing: true,
        emoteKind: "wave",
        emoteRemainingSec: 1.8,
        emoteElapsedSec: 0.05,
        speaking: true,
      });
      expect(greetAfterConversing).toEqual({
        worldAnim: greetExpected.worldAnim,
        expression: greetExpected.expression,
        blush: greetExpected.blush,
      });
    } finally {
      director.dispose();
    }
  });
});
