import { describe, expect, it } from "vitest";

import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  EMPTY_RUN_TOTALS,
  type CommodoreAsk,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  commodoreAvatarKey,
  type AvatarBook,
  type WorldCommodoreGifts,
} from "@fleet-console/protocol/features/commodore/shared/avatars";

import type { ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
import { isRestingWorldMonggle } from "./activities/activity-contract.js";
import { distanceToBrookEdge } from "./engine/brook-geometry.js";
import { nearestMainRoadPoint, WORLD_REGION_SITES } from "./engine/world-layout.js";
import {
  ACTOR_COMMAND_REACTION_DURATION_SEC,
  resolveActorCommandReactionPreset,
  resolveActorStateTransitionReaction,
} from "../../character/motion/actor-presentation-policy.js";
import type { TheWorldClientDeps } from "./deps.js";
import {
  resolveVillageAuraState,
  resolveVillageSkyPinStatus,
  resolveVillageWorkSource,
} from "./village-aura-state.js";
import {
  buildWorldSnapshot,
  MAX_WORLD_PLACE_RADIUS,
  PLAZA_ZONE_RADIUS,
} from "./world-projection.js";
import {
  buildCreateRoutineMessage,
  buildEditRoutineMessage,
  buildRunRoutineNowMessage,
  projectCommodoreRoutines,
} from "../shared/world-routine-commands.js";

function makeSummary(overrides: Partial<ConsoleCommodoreSummary> & { readonly commodoreId: string }): ConsoleCommodoreSummary {
  return {
    commodoreId: overrides.commodoreId,
    ...(overrides.alias !== undefined ? { alias: overrides.alias } : {}),
    label: overrides.label ?? "Default Label",
    theaters: overrides.theaters ?? [{ theaterId: "th-1", label: "fleet-harness", status: "available" }],
    active: overrides.active ?? true,
    run: overrides.run ?? {
      phase: "idle",
      totals: { ...EMPTY_RUN_TOTALS, session: 1 },
    },
  };
}

function makeOpenAsk(id: string): CommodoreAsk {
  return {
    id,
    at: 1_700_000_000_000,
    reason: "confirm",
    objectiveId: null,
    questions: [],
  };
}

function createWorldDepsFixture(options: {
  readonly locale: "en" | "ko";
  readonly commodores: readonly ConsoleCommodoreSummary[];
  readonly asksByCommodoreId: ReadonlyMap<string, readonly CommodoreAsk[]>;
  readonly clusters?: readonly ObjectiveCluster[];
}): TheWorldClientDeps {
  return {
    commodore: {
      language: () => options.locale,
      read: (commodoreId: string) => ({
        commodoreId,
        active: true,
        stalled: [],
        enabled: true,
        peek: false,
        view: null,
        asks: options.asksByCommodoreId.get(commodoreId) ?? [],
      }),
    },
    readCommodores: () => options.commodores,
    readTheaterMetrics: () => ({}),
    clusters: {
      get: () => options.clusters ?? [],
    },
    readObjectiveRecords: () => [],
  } as unknown as TheWorldClientDeps;
}

describe("world commodore projection", () => {
  it("projects commodore identity, appearance, hat, and state while keeping surface-only entities separate", () => {
    const commodores: readonly ConsoleCommodoreSummary[] = [
      makeSummary({
        commodoreId: "cmd-bori",
        alias: "  보리 사령관  ",
        label: "Bori",
        run: {
          phase: "turn",
          step: "edit",
          totals: { ...EMPTY_RUN_TOTALS, session: 3, actions: 5 },
        },
      }),
      makeSummary({
        commodoreId: "cmd-mong",
        alias: "   ",
        label: "  Harbor Lead  ",
        run: {
          phase: "turn",
          step: "think",
          totals: { ...EMPTY_RUN_TOTALS, session: 2 },
        },
      }),
      makeSummary({
        commodoreId: "cmd-retry",
        alias: "",
        label: "   ",
        run: {
          phase: "retrying",
          reason: "rate_limited",
          totals: { ...EMPTY_RUN_TOTALS, session: 1 },
        },
      }),
      makeSummary({
        commodoreId: "cmd-err",
        label: "Fallback Err",
        run: {
          phase: "error",
          reason: "auth_required",
          totals: { ...EMPTY_RUN_TOTALS, session: 1 },
        },
      }),
    ];

    const avatarBook: AvatarBook = {
      // Promoted quaker locks signature tone ("crimson") even if a non-null tone were present.
      [commodoreAvatarKey("cmd-bori")]: { base: 17, tone: "teal", origin: 2 },
      [commodoreAvatarKey("cmd-mong")]: { base: 1, tone: "rose", origin: 1 },
      [commodoreAvatarKey("cmd-retry")]: { base: 2, tone: null, origin: 2 },
      // cmd-err intentionally omitted to exercise deterministic fallbackMongleBase.
    };

    const commodoreGifts: WorldCommodoreGifts = {
      // "none" must stay distinct from null for quaker shader cap removal.
      "cmd-bori": "none",
      "cmd-mong": "crown",
    };

    const asksByCommodoreId = new Map<string, readonly CommodoreAsk[]>([
      ["cmd-mong", [makeOpenAsk("ask-1"), makeOpenAsk("ask-2")]],
    ]);

    const worldOnlyCluster: ObjectiveCluster = {
      id: "cluster-1",
      theaterId: "th-1",
      commodoreId: "cmd-bori",
      title: "World-only objective",
      root: "obj-root-1",
      members: [
        {
          objectiveId: "obj-member-1",
          label: "Investigate",
          name: "Scout",
          after: [],
          progress: "running",
        },
      ],
    };

    const deps = createWorldDepsFixture({
      locale: "en",
      commodores,
      asksByCommodoreId,
      clusters: [worldOnlyCluster],
    });

    const worldSnapshot = buildWorldSnapshot(deps, avatarBook, {}, {}, {}, {}, commodoreGifts);

    const worldCommodores = worldSnapshot.actors.filter((actor) => actor.role === "commodore");
    expect(worldCommodores).toHaveLength(commodores.length);

    expect(worldCommodores[0]).toMatchObject({
      id: "commodore:cmd-bori",
      name: "보리 사령관",
      baseId: 17,
      tone: "crimson",
      quaker: "bori",
      hat: "none",
      state: "running",
      activity: "edit",
      workStep: "edit",
      needsAttention: false,
      askCount: 0,
    });
    expect(worldCommodores[1]).toMatchObject({
      name: "Harbor Lead",
      baseId: 1,
      tone: "rose",
      hat: "crown",
      state: "decision",
      activity: "think",
      workStep: "think",
      needsAttention: true,
      askCount: 2,
    });
    // Blank alias/label falls back to locale-matched base name; retrying maps to unified error state (P0-2).
    expect(worldCommodores[2]).toMatchObject({
      name: "Cloud",
      baseId: 2,
      hat: null,
      state: "error",
      workStep: null,
    });
    expect(worldCommodores[3]).toMatchObject({
      name: "Fallback Err",
      hat: null,
      state: "error",
      workStep: null,
    });

    // World-only entities remain exclusively in The World snapshot with hat: null,
    // and objective commander names never collide with any commodore or default 18-avatar name.
    const worldOnlyActors = worldSnapshot.actors.filter((actor) => actor.role !== "commodore");
    expect(worldOnlyActors.map((actor) => ({ role: actor.role, hat: actor.hat }))).toEqual([
      { role: "commander", hat: null },
      { role: "member", hat: null },
    ]);
    const commodoreNameSet = new Set(worldCommodores.map((a) => a.name.toLowerCase()));
    const commanderActor = worldOnlyActors.find((a) => a.role === "commander")!;
    expect(commodoreNameSet.has(commanderActor.name.toLowerCase())).toBe(false);
    expect(commanderActor.name).toBe("World-only Cmdr");
  });
});

describe("world village 2-ring district clearance and shared-theater projection", () => {
  it("keeps 7-to-12 two-ring districts non-overlapping and tags shared districts with co-owner tones", () => {
    for (const count of [7, 8, 9, 10, 12] as const) {
      const theaters = Array.from({ length: count }, (_, idx) => ({
        theaterId: idx === 0 ? "th-shared" : `th-${count}-${idx}`,
        label: idx === 0 ? "nebula-design-kit" : `district-${idx}`,
        status: "available" as const,
      }));
      const commodores: readonly ConsoleCommodoreSummary[] = [
        makeSummary({ commodoreId: "cmd-tori", alias: "토리", theaters }),
        makeSummary({
          commodoreId: "cmd-bori",
          alias: "보리",
          theaters: [{ theaterId: "th-shared", label: "nebula-design-kit", status: "available" }],
        }),
      ];
      const avatarBook: AvatarBook = {
        [commodoreAvatarKey("cmd-tori")]: { base: 16, tone: null, origin: 2 },
        [commodoreAvatarKey("cmd-bori")]: { base: 17, tone: null, origin: 2 },
      };
      const deps = createWorldDepsFixture({
        locale: "ko",
        commodores,
        asksByCommodoreId: new Map(),
      });
      const snapshot = buildWorldSnapshot(deps, avatarBook, {}, {}, {}, {}, {});
      const tori = snapshot.villages.find((v) => v.commodoreId === "cmd-tori");
      expect(tori).toBeDefined();
      expect(tori!.districts).toHaveLength(count);
      let minPairDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < tori!.districts.length; i += 1) {
        const a = tori!.districts[i]!;
        for (let j = i + 1; j < tori!.districts.length; j += 1) {
          const b = tori!.districts[j]!;
          const dist = Math.hypot(a.x - b.x, a.z - b.z);
          if (dist < minPairDist) minPairDist = dist;
        }
      }
      // 2중 동심원 배치에서 소형 마차·2층 건물 외벽이 관통하지 않는 최소 중심 간격 보장(기존 3.84m 대비 대폭 확장)
      expect(minPairDist).toBeGreaterThanOrEqual(count === 7 ? 5.6 : 4.6);

      const shared = tori!.districts.find((d) => d.theaterId === "th-shared");
      const exclusive = tori!.districts.find((d) => d.theaterId !== "th-shared");
      expect(shared?.sharedCoOwnerCount).toBe(2);
      expect(shared?.sharedCoOwnerTones).toHaveLength(2);
      expect(shared?.sharedCoOwnerTones?.[0]).toBe(tori!.tone);
      expect(exclusive?.sharedCoOwnerCount).toBeUndefined();
    }
  });

  it("scopes district activeWorkStep and needsAttention to matched objective clusters instead of leaking commodore-wide state onto idle districts", () => {
    const commodores: readonly ConsoleCommodoreSummary[] = [
      makeSummary({
        commodoreId: "cmd-tori",
        alias: "토리",
        run: {
          phase: "turn",
          step: "edit",
          totals: { ...EMPTY_RUN_TOTALS, session: 3 },
        },
        theaters: [
          { theaterId: "th-atlas", label: "starlight-atlas", status: "available" },
          { theaterId: "th-nebula", label: "nebula-design-kit", status: "available" },
          { theaterId: "th-orbit", label: "orbit-gateway", status: "available" },
        ],
      }),
    ];
    const clusters: readonly ObjectiveCluster[] = [
      {
        id: "objective:obj-atlas",
        theaterId: "th-atlas",
        commodoreId: "cmd-tori",
        title: "아틀라스 색인",
        root: "obj-atlas",
        row: { order: 0, fold: ["obj-atlas"] },
        members: [{ objectiveId: "mem-1", label: "Run", name: "Worker", after: [], progress: "running" }],
      },
      {
        id: "objective:obj-nebula",
        theaterId: "th-nebula",
        commodoreId: "cmd-tori",
        title: "네뷸라 대비 검수",
        root: "obj-nebula",
        row: { order: 1, fold: ["obj-nebula"], glyph: "review", personTurnAt: 1_700_000_000_000 },
        members: [],
      },
    ];
    const asksByCommodoreId = new Map<string, readonly CommodoreAsk[]>([
      ["cmd-tori", [{ ...makeOpenAsk("ask-atlas"), objectiveId: "obj-atlas" }]],
    ]);
    const deps = createWorldDepsFixture({
      locale: "ko",
      commodores,
      asksByCommodoreId,
      clusters,
    });
    const snapshot = buildWorldSnapshot(deps, null, {}, {}, {}, {}, {});
    const tori = snapshot.villages.find((v) => v.commodoreId === "cmd-tori")!;
    const atlas = tori.districts.find((d) => d.theaterId === "th-atlas")!;
    const nebula = tori.districts.find((d) => d.theaterId === "th-nebula")!;
    const orbit = tori.districts.find((d) => d.theaterId === "th-orbit")!;

    expect(atlas.activeWorkStep).not.toBeNull();
    expect(atlas.needsAttention).toBe(true);
    expect(nebula.activeWorkStep).toBeNull();
    expect(nebula.needsAttention).toBe(true);
    expect(orbit.activeWorkStep).toBeNull();
    expect(orbit.needsAttention).toBe(false);
  });
});

describe("village seats across the wide meadow", () => {
  it("keeps every other village in place when a Commodore leaves, the list is reordered or a village grows", () => {
    const place = (rows: readonly ConsoleCommodoreSummary[]) => new Map(
      buildWorldSnapshot(createWorldDepsFixture({ locale: "ko", commodores: rows, asksByCommodoreId: new Map() }), null)
        .villages.map((v) => [v.commodoreId, `${v.x},${v.z},${v.gateAngle}`]),
    );
    const rows = Array.from({ length: 6 }, (_, seat) => ({ ...makeSummary({ commodoreId: `cmd-${seat}`, alias: `${seat}` }), world: { villageSeat: seat } }));
    const before = place(rows);
    // 구역이 늘어 마을이 커져도 자리는 번호만 따른다.
    const theaters = Array.from({ length: 9 }, (_, i) => ({ theaterId: `th-${i}`, label: `${i}`, status: "available" as const }));
    const after = place([rows[5]!, { ...rows[3]!, theaters }, rows[0]!, rows[4]!, rows[1]!]);
    for (const [id, position] of after) expect(position).toBe(before.get(id));
    // 자리 번호를 싣지 않는 옛 호스트에서는 목록 순서가 곧 첫 배정이다.
    expect(place(rows.map(({ world: _world, ...row }) => row))).toEqual(before);
  });

  it("keeps 18, 30, 36, and 96 commodore villages non-overlapping, clear of plaza, brook, main roads and regions", () => {
    for (const count of [18, 30, 36, 96] as const) {
      const commodores: ConsoleCommodoreSummary[] = Array.from({ length: count }, (_, idx) => {
        // Mix small, medium, and large (up to 9-district, r=12.7m) villages to stress-test clearance.
        const theaterCount = idx % 5 === 0 ? 9 : idx % 3 === 0 ? 5 : 2;
        const theaters = Array.from({ length: theaterCount }, (__, tIdx) => ({
          theaterId: `th-${count}-${idx}-${tIdx}`,
          label: `proj-${idx}-${tIdx}`,
          status: "available" as const,
        }));
        return makeSummary({
          commodoreId: `cmd-${count}-${idx}`,
          alias: `사령관-${idx + 1}`,
          theaters,
        });
      });

      const deps = createWorldDepsFixture({
        locale: "ko",
        commodores,
        asksByCommodoreId: new Map(),
      });
      const snapshot = buildWorldSnapshot(deps, null, {}, {}, {}, {}, {});
      expect(snapshot.villages).toHaveLength(count);

      let minPairClearance = Number.POSITIVE_INFINITY;
      for (let i = 0; i < snapshot.villages.length; i += 1) {
        const a = snapshot.villages[i]!;
        const radial = Math.hypot(a.x, a.z);
        expect(radial).toBeLessThanOrEqual(MAX_WORLD_PLACE_RADIUS);

        const plazaClearance = Math.hypot(a.x - 0, a.z - -1.5) - (PLAZA_ZONE_RADIUS + a.radius);
        expect(plazaClearance).toBeGreaterThanOrEqual(4.0);

        const brookClearance = distanceToBrookEdge(a.x, a.z) - a.radius;
        expect(brookClearance).toBeGreaterThanOrEqual(2.0);
        expect(nearestMainRoadPoint(a.x, a.z).distance - a.radius).toBeGreaterThanOrEqual(4.0);
        for (const region of WORLD_REGION_SITES) {
          expect(Math.hypot(a.x - region.x, a.z - region.z)).toBeGreaterThan(region.radius + a.radius);
        }

        for (let j = i + 1; j < snapshot.villages.length; j += 1) {
          const b = snapshot.villages[j]!;
          const clearance = Math.hypot(a.x - b.x, a.z - b.z) - (a.radius + b.radius);
          if (clearance < minPairClearance) minPairClearance = clearance;
        }
      }

      expect(minPairClearance).toBeGreaterThanOrEqual(6.0);
    }
  });
});

describe("fleet routine projection and structured command directives", () => {
  it("projects running, paused, scheduled-within-24h (crossing midnight), and attention routine states for the board and village windmill", () => {
    // 2026-12-06 23:00 Asia/Seoul (UTC 14:00) — midnight-crossing routines within 24h must still count.
    const now = Date.UTC(2026, 11, 6, 14, 0, 0);
    const runningProj = projectCommodoreRoutines({
      commodoreId: "cmd-tori",
      commodoreActorId: "commodore:cmd-tori",
      commodoreName: "토리",
      commodoreTone: "cerulean",
      villageId: "village:cmd-tori",
      routines: [
        {
          id: "r_morning",
          name: "아침 브리핑",
          task: "전 구역 현황을 요약해 줘.",
          schedule: { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] },
          enabled: true,
          createdAt: now - 86_400_000,
          updatedAt: now - 3_600_000,
          lastRunAt: now - 30_000,
        },
        {
          id: "r_later",
          name: "이틀 뒤 점검",
          task: "장기 점검을 수행해 줘.",
          schedule: { kind: "once", at: now + 30 * 3_600_000 },
          enabled: true,
          createdAt: now - 86_400_000,
          updatedAt: now - 3_600_000,
        },
        {
          id: "r_paused",
          name: "주간 감사",
          task: "보안 경계를 점검해 줘.",
          schedule: { kind: "every", minutes: 120 },
          enabled: false,
          pausedBy: "person",
          createdAt: now - 86_400_000,
          updatedAt: now - 1_800_000,
        },
      ],
      run: {
        phase: "turn",
        step: "run",
        routineTimeZone: "Asia/Seoul",
        routineNextRuns: {
          r_morning: now + 90 * 60_000,
          r_later: now + 30 * 3_600_000,
        },
      },
      signal: {
        lastRoutineWakeAt: now - 25_000,
        activeRoutineTurn: true,
        lastRoutineOutcome: null,
        lastRoutineResultAt: null,
      },
      nowMs: now,
    });

    expect(runningProj.enabledCount).toBe(2);
    expect(runningProj.totalCount).toBe(3);
    expect(runningProj.villageRunning).toBe(true);
    expect(runningProj.villageNeedsAttention).toBe(false);
    expect(runningProj.items[0]?.runtimeState).toBe("running");
    expect(runningProj.items[0]?.isScheduledWithin24h).toBe(true);
    expect(runningProj.items[1]?.isScheduledWithin24h).toBe(false);
    expect(runningProj.items[2]?.runtimeState).toBe("paused");
    expect(runningProj.items[2]?.isScheduledWithin24h).toBe(false);

    const errorProj = projectCommodoreRoutines({
      commodoreId: "cmd-bori",
      commodoreActorId: "commodore:cmd-bori",
      commodoreName: "보리",
      commodoreTone: "amber",
      villageId: "village:cmd-bori",
      routines: [
        {
          id: "r_check",
          name: "결제 점검",
          task: "하버 커머스 재고 잠금을 확인해 줘.",
          schedule: { kind: "every", minutes: 60 },
          enabled: true,
          createdAt: now - 86_400_000,
          updatedAt: now - 600_000,
          lastRunAt: now - 120_000,
        },
      ],
      run: {
        phase: "retrying",
        reason: "rate_limited",
        routineTimeZone: "Asia/Seoul",
        routineNextRuns: { r_check: now + 3_600_000 },
      },
      signal: {
        lastRoutineWakeAt: now - 120_000,
        activeRoutineTurn: false,
        lastRoutineOutcome: "error",
        lastRoutineResultAt: now - 60_000,
        lastRoutineError: "rate_limited",
      },
      nowMs: now,
    });

    expect(errorProj.villageRunning).toBe(false);
    expect(errorProj.villageNeedsAttention).toBe(true);
    expect(errorProj.items[0]?.runtimeState).toBe("attention");
    expect(errorProj.items[0]?.lastOutcome).toBe("error");
    expect(errorProj.items[0]?.lastError).toBe("rate_limited");
  });

  it("formats structured create, edit, and run-now routine directives cleanly", () => {
    const createMsg = buildCreateRoutineMessage(
      {
        commodoreId: "cmd-tori",
        commodoreName: "토리",
        districtLabel: "starlight-atlas",
        theaterId: "th-atlas",
        name: "아침 브리핑",
        task: "미결 이슈를 요약해 줘.",
        schedule: { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] },
      },
      "ko",
      "Asia/Seoul",
    );
    expect(createMsg).toContain("아침 브리핑");
    expect(createMsg).toContain("starlight-atlas");
    expect(createMsg).toContain('action: "add"');

    const editMsg = buildEditRoutineMessage(
      {
        routineId: "r_123",
        currentName: "아침 브리핑",
        name: "오전 점검",
        task: "우선순위 높은 목표만 요약해 줘.",
        schedule: { kind: "every", minutes: 120 },
      },
      "ko",
      "Asia/Seoul",
    );
    expect(editMsg).toContain("r_123");
    expect(editMsg).toContain('action: "update"');
    expect(editMsg).toContain("오전 점검");

    const runMsg = buildRunRoutineNowMessage(
      { routineId: "r_123", name: "오전 점검", task: "우선순위 높은 목표만 요약해 줘." },
      "ko",
    );
    expect(runMsg).toContain("r_123");
    expect(runMsg).toContain("오전 점검");
    expect(runMsg).toContain("즉시 실행");
  });

  it("resolves The World command reaction durations, scene hopBoost, suppression, and state-transition priority", () => {
    expect(ACTOR_COMMAND_REACTION_DURATION_SEC).toEqual({
      cheer: 1.6,
      clap: 1.4,
      wave: 1.2,
    });

    // The World command reactions keep per-kind scene hopBoost values
    expect(resolveActorCommandReactionPreset({ kind: "cheer" })).toEqual({
      kind: "cheer",
      durationSec: 1.6,
      hopBoost: 1.35,
    });
    expect(resolveActorCommandReactionPreset({ kind: "clap" })).toEqual({
      kind: "clap",
      durationSec: 1.4,
      hopBoost: 0.72,
    });
    expect(resolveActorCommandReactionPreset({ kind: "wave" })).toEqual({
      kind: "wave",
      durationSec: 1.2,
      hopBoost: 0.65,
    });

    // Suppression guards: disabled, still, reducedMotion, dragging, and needsAttention priority
    expect(resolveActorCommandReactionPreset({ kind: "wave", enabled: false })).toBeNull();
    expect(resolveActorCommandReactionPreset({ kind: "wave", still: true })).toBeNull();
    expect(resolveActorCommandReactionPreset({ kind: "wave", reducedMotion: true })).toBeNull();
    expect(resolveActorCommandReactionPreset({ kind: "wave", dragging: true })).toBeNull();
    expect(resolveActorCommandReactionPreset({ kind: "cheer", needsAttention: true })).toBeNull();

    // The World default state transitions remain unchanged (no regression)
    expect(
      resolveActorStateTransitionReaction(
        { state: "running", activity: "run", workStep: null, needsAttention: false },
        { state: "done", activity: null, workStep: null, needsAttention: false },
      ),
    ).toEqual({ kind: "emote", emote: "cheer", durationSec: 1.2, hopBoost: 1.35 });

    expect(
      resolveActorStateTransitionReaction(
        { state: "idle", activity: null, workStep: null, needsAttention: false },
        { state: "decision", activity: null, workStep: null, needsAttention: true },
      ),
    ).toEqual({ kind: "surprised", durationSec: 0.72, hopBoost: 0.92 });
  });

  it("aligns village aura, sky pin status, and self vs team activity with real Console running/error/retrying states", () => {
    const commodores: readonly ConsoleCommodoreSummary[] = [
      // 1) Dori: fresh objective only, commodore idle -> idle (no false working)
      makeSummary({
        commodoreId: "cmd-dori",
        alias: "도리",
        theaters: [{ theaterId: "th-dori", label: "dori-repo", status: "available" }],
      }),
      // 2) Bori: commenced/open objective with no running session, commodore idle -> idle
      makeSummary({
        commodoreId: "cmd-bori",
        alias: "보리",
        theaters: [{ theaterId: "th-bori", label: "bori-repo", status: "available" }],
      }),
      // 3) Tori: commodore idle while team member is actively running -> self idle, team working
      makeSummary({
        commodoreId: "cmd-tori",
        alias: "토리",
        theaters: [{ theaterId: "th-tori", label: "tori-repo", status: "available" }],
      }),
      // 4) Retry: commodore retrying while team member is running -> error/retrying takes precedence
      makeSummary({
        commodoreId: "cmd-retry",
        alias: "리라",
        run: { phase: "retrying", reason: "rate_limited", totals: EMPTY_RUN_TOTALS },
        theaters: [{ theaterId: "th-retry", label: "retry-repo", status: "available" }],
      }),
      // 5) Self turn with null step -> running with workStep: null (no "delegate" fallback)
      makeSummary({
        commodoreId: "cmd-self",
        alias: "별이",
        run: { phase: "turn", totals: EMPTY_RUN_TOTALS },
        theaters: [{ theaterId: "th-self", label: "self-repo", status: "available" }],
      }),
    ];

    const clusters: readonly ObjectiveCluster[] = [
      {
        id: "objective:obj-dori-fresh",
        theaterId: "th-dori",
        commodoreId: "cmd-dori",
        title: "크로니클 링크 점검",
        row: { order: 0, fold: [], glyph: "fresh" },
        members: [],
      },
      {
        id: "objective:obj-bori-idle",
        theaterId: "th-bori",
        commodoreId: "cmd-bori",
        title: "유휴 진행 목표",
        root: "obj-bori-idle",
        row: { order: 0, fold: ["obj-bori-idle"] },
        members: [{ objectiveId: "mem-bori-open", label: "Idle step", name: "Scout", after: [], progress: "open" }],
      },
      {
        id: "objective:obj-tori-team",
        theaterId: "th-tori",
        commodoreId: "cmd-tori",
        title: "팀 실행 목표",
        root: "obj-tori-team",
        row: { order: 0, fold: ["obj-tori-team"] },
        members: [{ objectiveId: "mem-tori-run", label: "Edit", name: "Builder", after: [], progress: "running" }],
      },
      {
        id: "objective:obj-tori-paused",
        theaterId: "th-tori",
        commodoreId: "cmd-tori",
        title: "더 최근에 시작했지만 멈춰 있는 목표",
        root: "obj-tori-paused",
        row: { order: 1, fold: ["obj-tori-paused"], createdAt: 100 },
        members: [],
      },
      {
        id: "objective:obj-retry-team",
        theaterId: "th-retry",
        commodoreId: "cmd-retry",
        title: "재시도 중 팀 목표",
        root: "obj-retry-team",
        row: { order: 0, fold: ["obj-retry-team"] },
        members: [{ objectiveId: "mem-retry-run", label: "Edit", name: "Worker", after: [], progress: "running" }],
      },
    ];

    const deps = createWorldDepsFixture({
      locale: "ko",
      commodores,
      asksByCommodoreId: new Map(),
      clusters,
    });
    const snapshot = buildWorldSnapshot(deps, null, {}, {}, {}, {}, {});

    const findVillage = (cid: string) => snapshot.villages.find((v) => v.commodoreId === cid)!;
    const findCommodore = (cid: string) => snapshot.actors.find((a) => a.role === "commodore" && a.commodoreId === cid)!;

    // 1) Dori (fresh only): idle across actor, village aura, and sky pin
    const doriVillage = findVillage("cmd-dori");
    const doriActor = findCommodore("cmd-dori");
    expect(doriActor.state).toBe("idle");
    expect(doriActor.onDuty).toBe(false);
    expect(doriVillage.workStep).toBeNull();
    expect(doriVillage.teamWorking).toBe(false);
    expect(resolveVillageWorkSource(doriVillage, snapshot.actors)).toBe("none");
    expect(resolveVillageAuraState(doriVillage, snapshot.actors)).toBe("idle");

    // 2) Bori (commenced open objective, no running session): idle across actor, village aura, and sky pin
    const boriVillage = findVillage("cmd-bori");
    const boriActor = findCommodore("cmd-bori");
    expect(boriActor.state).toBe("idle");
    expect(boriActor.onDuty).toBe(false);
    expect(snapshot.expeditions?.some(ship => ship.id === "obj-bori-idle")).toBe(true);
    expect(boriActor.expedition).toBeUndefined();
    expect(isRestingWorldMonggle(boriActor)).toBe(true);
    expect(boriVillage.workStep).toBeNull();
    expect(boriVillage.teamWorking).toBe(false);
    expect(resolveVillageWorkSource(boriVillage, snapshot.actors)).toBe("none");
    expect(resolveVillageAuraState(boriVillage, snapshot.actors)).toBe("idle");

    // 3) Tori (commodore idle + team member running): self stays idle, team owns running state
    const toriVillage = findVillage("cmd-tori");
    const toriActor = findCommodore("cmd-tori");
    const toriMember = snapshot.actors.find((a) => a.id === "member:mem-tori-run")!;
    expect(toriActor.state).toBe("idle");
    expect(toriActor.onDuty).toBe(true);
    expect(toriActor.expedition?.id).toBe("obj-tori-team");
    expect(isRestingWorldMonggle(toriActor)).toBe(false);
    expect(snapshot.actors.find((a) => a.id === "commander:obj-tori-team")!.onDuty).toBeFalsy();
    expect(snapshot.navalObjectiveCount).toBe(2);
    expect(toriActor.workStep).toBeNull();
    expect(toriMember.state).toBe("running");
    expect(toriVillage.commodoreRunning).toBe(false);
    expect(toriVillage.teamWorking).toBe(true);
    expect(resolveVillageWorkSource(toriVillage, snapshot.actors)).toBe("team");
    expect(resolveVillageAuraState(toriVillage, snapshot.actors)).toBe("working");
    expect(resolveVillageSkyPinStatus(toriVillage, snapshot.actors)).toMatchObject({
      auraState: "working",
      kind: "running",
      workSource: "team",
      isRetrying: false,
    });

    // 4) Retry commodore + running team member: error/retrying is preserved and not masked by team work
    const retryVillage = findVillage("cmd-retry");
    const retryActor = findCommodore("cmd-retry");
    expect(retryActor.state).toBe("error");
    expect(retryActor.isRetrying).toBe(true);
    expect(resolveVillageAuraState(retryVillage, snapshot.actors)).toBe("error");
    expect(resolveVillageSkyPinStatus(retryVillage, snapshot.actors)).toMatchObject({
      auraState: "error",
      kind: "error",
      isRetrying: true,
      workSource: "team",
    });

    // 5) Self running turn with null step: stays generic working without "delegate" fallback
    const selfVillage = findVillage("cmd-self");
    const selfActor = findCommodore("cmd-self");
    expect(selfActor.state).toBe("running");
    expect(selfActor.workStep).toBeNull();
    expect(selfActor.activity).toBeNull();
    expect(selfVillage.commodoreRunning).toBe(true);
    expect(selfVillage.workStep).toBeNull();
    expect(resolveVillageWorkSource(selfVillage, snapshot.actors)).toBe("commodore");
    expect(resolveVillageAuraState(selfVillage, snapshot.actors)).toBe("working");

    // 6) Queued commodore stays idle in aura lighting while preserving queued status in sky pin metadata
    const queuedVillage = { ...doriVillage, commodoreQueued: true };
    expect(resolveVillageAuraState(queuedVillage)).toBe("idle");
    expect(resolveVillageSkyPinStatus(queuedVillage)).toMatchObject({
      auraState: "idle",
      kind: "queued",
      isRetrying: false,
      workSource: "none",
    });
  });
});
