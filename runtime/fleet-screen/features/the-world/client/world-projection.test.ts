import { describe, expect, it, vi } from "vitest";

import {
  COMMODORE_ROUTES,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  EMPTY_RUN_TOTALS,
  type CommodoreAsk,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  AVATARS_API_PATH,
  commodoreAvatarKey,
  DEFAULT_AVATAR_FUZZ,
  type AvatarBook,
  type WorldCommodoreGifts,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import {
  createCompanionCommodoreSource,
  projectCommodoresToCompanionActors,
} from "../../companion/client/companion-commodore-source.js";
import type { CompanionHostTransport } from "../../companion/shared/companion-types.js";
import type { ObjectiveCluster } from "../../objectives/shared/objective-clusters.js";
import {
  buildWorldActorRigSignature,
  type WorldCommodoreActorSpec,
} from "../shared/world-actor-identity.js";
import type { TheWorldClientDeps } from "./deps.js";
import { buildWorldSnapshot } from "./world-projection.js";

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

function pickSharedCommodoreFields(actor: WorldCommodoreActorSpec): WorldCommodoreActorSpec {
  return {
    id: actor.id,
    role: actor.role,
    commodoreId: actor.commodoreId,
    name: actor.name,
    baseId: actor.baseId,
    shape: actor.shape,
    tone: actor.tone,
    quaker: actor.quaker,
    hat: actor.hat,
    state: actor.state,
    activity: actor.activity,
    workStep: actor.workStep,
    needsAttention: actor.needsAttention,
    askCount: actor.askCount,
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

describe("world and companion shared commodore projection", () => {
  it("projects identical identity, appearance, hat, and state across The World and Companion while keeping surface-only entities separate", () => {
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
    const openAskCounts = new Map<string, number>([["cmd-mong", 2]]);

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
    const companionActors = projectCommodoresToCompanionActors(
      "home-conn",
      commodores,
      avatarBook,
      openAskCounts,
      "en-US",
      commodoreGifts,
    );

    const worldCommodores = worldSnapshot.actors.filter((actor) => actor.role === "commodore");
    expect(worldCommodores).toHaveLength(commodores.length);
    expect(companionActors).toHaveLength(commodores.length);

    for (let i = 0; i < commodores.length; i += 1) {
      const worldActor = worldCommodores[i]!;
      const companionActor = companionActors[i]!;
      expect(pickSharedCommodoreFields(worldActor as WorldCommodoreActorSpec)).toEqual(
        pickSharedCommodoreFields(companionActor),
      );
      expect(buildWorldActorRigSignature(worldActor)).toBe(buildWorldActorRigSignature(companionActor));
      expect(companionActor.connectionId).toBe("home-conn");
      expect("connectionId" in worldActor).toBe(false);
    }

    // Verify specific contract semantics on the shared output.
    expect(companionActors[0]).toMatchObject({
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
    expect(companionActors[1]).toMatchObject({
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
    // Blank alias/label falls back to locale-matched base name; retrying preserves existing World idle state.
    expect(companionActors[2]).toMatchObject({
      name: "Cloud",
      baseId: 2,
      hat: null,
      state: "idle",
      workStep: null,
    });
    expect(companionActors[3]).toMatchObject({
      name: "Fallback Err",
      hat: null,
      state: "error",
      workStep: null,
    });

    // World-only entities remain exclusively in The World snapshot with hat: null.
    const worldOnlyRoles = worldSnapshot.actors
      .filter((actor) => actor.role !== "commodore")
      .map((actor) => ({ role: actor.role, hat: actor.hat }));
    expect(worldOnlyRoles).toEqual([
      { role: "commander", hat: null },
      { role: "member", hat: null },
    ]);
  });

  it("hydrates cold-start open asks, avatarFuzz, and live commodoreGifts without redundant emissions", async () => {
    const summary = makeSummary({
      commodoreId: "cmd-cold",
      alias: "Bori",
      run: { phase: "idle", totals: { ...EMPTY_RUN_TOTALS, session: 1 } },
    });

    let serverFuzz = 0.65;
    const stateRequests: unknown[] = [];

    const transport: CompanionHostTransport = {
      request: vi.fn(async (connectionId: string, contractPath: string, init?: RequestInit): Promise<Response> => {
        if (connectionId !== "home-1") return new Response("unknown", { status: 404 });
        if (contractPath === COMMODORE_ROUTES.list) {
          return new Response(JSON.stringify({ commodores: [summary], order: [summary.commodoreId] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/commodore/state") {
          stateRequests.push(init?.body ? JSON.parse(String(init.body)) : null);
          return new Response(
            JSON.stringify({
              commodoreId: summary.commodoreId,
              asks: { open: 2, objectives: {} },
              state: { asks: [makeOpenAsk("ask-1"), makeOpenAsk("ask-2")] },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (contractPath === AVATARS_API_PATH) {
          return new Response(
            JSON.stringify({
              avatars: {
                [commodoreAvatarKey("cmd-cold")]: { base: 17, tone: null, origin: 1 },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (contractPath === "/api/v1/settings/global") {
          return new Response(JSON.stringify({ avatarFuzz: serverFuzz }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (contractPath === "/api/v1/objectives/events") {
          const stream = new ReadableStream<Uint8Array>({ start() {} });
          return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
        }
        return new Response("not found", { status: 404 });
      }) as CompanionHostTransport["request"],
    };

    const fuzzEvents: number[] = [];
    const actorUpdates: number[] = [];
    const source = createCompanionCommodoreSource({
      homeConnectionId: "home-1",
      transport,
      locale: "ko",
      commodoreGifts: { "cmd-cold": "explorer" },
      onActorsChanged(actors) {
        actorUpdates.push(actors.length);
      },
      onAvatarFuzzChanged(fuzz) {
        fuzzEvents.push(fuzz);
      },
    });

    // Cold-start must reach decision/needsAttention=true BEFORE any SSE event arrives, matching The World.
    await vi.waitFor(() => {
      const actor = source.getActors()[0];
      expect(actor?.state).toBe("decision");
      expect(actor?.needsAttention).toBe(true);
      expect(actor?.askCount).toBe(2);
      expect(actor?.hat).toBe("explorer");
      expect(source.getAvatarFuzz()).toBe(0.65);
    });

    // Read-only state query must omit language so server does not broadcast/mutate state.
    expect(stateRequests).toEqual([{ commodoreId: "cmd-cold" }]);
    expect(fuzzEvents).toEqual([0.65]);

    // Identical settings refresh does not re-emit onAvatarFuzzChanged.
    await source.refreshNow();
    expect(fuzzEvents).toEqual([0.65]);

    // Changed settings refresh emits the new sanitized fuzz once.
    serverFuzz = 0.35;
    await source.refreshNow();
    expect(source.getAvatarFuzz()).toBe(0.35);
    expect(fuzzEvents).toEqual([0.65, 0.35]);

    // Identical gift map emits nothing; changed gift map updates actor hat.
    const updatesBeforeSameGift = actorUpdates.length;
    source.setCommodoreGifts({ "cmd-cold": "explorer" });
    expect(actorUpdates.length).toBe(updatesBeforeSameGift);

    source.setCommodoreGifts({ "cmd-cold": "crown" });
    expect(actorUpdates.length).toBe(updatesBeforeSameGift + 1);
    expect(source.getActors()[0]?.hat).toBe("crown");

    // Clearing homeConnectionId resets fuzz to DEFAULT_AVATAR_FUZZ.
    source.setHomeConnectionId(null);
    expect(source.getAvatarFuzz()).toBe(DEFAULT_AVATAR_FUZZ);
    expect(fuzzEvents).toEqual([0.65, 0.35, DEFAULT_AVATAR_FUZZ]);

    source.dispose();
  });
});
