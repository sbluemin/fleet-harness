import fs from "node:fs";

import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { describe, expect, it } from "vitest";

import { clustersOf } from "../client/clusters.js";
import {
  findAnyObjective,
  finishedObjectives,
  finishedObjectivesLoaded,
  installObjectiveState,
  loadFinishedObjectives,
  loadObjective,
} from "../client/objectives-state.js";

const OBJECTIVE_CLUSTERS_VECTOR = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../../fleet-protocol/features/objectives/shared/vectors/objective-clusters.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  readonly beforeDone: Objective;
  readonly afterDone: Objective;
};

describe("objective clusters projection contract", () => {
  it("reports member awaitingInput separately from blocked and done mission progress", () => {
    const activity = new Map<string, "idle" | "running" | "awaiting" | "background" | "dormant">([
      ["obj-1", "idle"],
      ["member-research", "idle"],
      ["member-build", "idle"],
    ]);
    const clusterMember = (objective: Objective, id: string) =>
      clustersOf([objective], new Map(activity))[0]!.members.find((member) => member.objectiveId === id)!;

    activity.set("member-build", "awaiting");
    expect(clusterMember(OBJECTIVE_CLUSTERS_VECTOR.beforeDone, "member-build")).toMatchObject({
      progress: "blocked",
      awaitingInput: true,
    });
    activity.set("member-build", "idle");
    expect(clusterMember(OBJECTIVE_CLUSTERS_VECTOR.beforeDone, "member-build")).toMatchObject({
      progress: "blocked",
      awaitingInput: false,
    });

    activity.set("member-research", "awaiting");
    expect(clusterMember(OBJECTIVE_CLUSTERS_VECTOR.afterDone, "member-research")).toMatchObject({
      progress: "done",
      awaitingInput: true,
    });
  });

  it("retains a fetched incomplete archived objective across finished-list reloads and reconciles it on reconnect", async () => {
    const archivedIncomplete: Objective = {
      ...OBJECTIVE_CLUSTERS_VECTOR.beforeDone,
      id: "obj-archived-open",
      commodoreId: "comm-archive",
      title: "보관된 미완료 목표",
      done: null,
      removed: null,
      archived: true,
    };
    const purgedWhileDisconnected: Objective = {
      ...archivedIncomplete,
      id: "obj-archived-purged",
      title: "단절 중 영구 삭제된 목표",
    };
    let purged = false;
    const reconnectHandlers = new Set<() => void>();
    const eventHandlers = new Map<string, (payload: unknown) => void>();
    const dispose = installObjectiveState({
      api: {
        fetch: async (path: string, init?: RequestInit) => {
          if (path.endsWith("/objective/get")) {
            const body = JSON.parse(String(init?.body ?? "{}")) as { objectiveId?: string };
            if (body.objectiveId === archivedIncomplete.id) {
              return new Response(JSON.stringify({ objective: archivedIncomplete }), { status: 200 });
            }
            if (body.objectiveId === purgedWhileDisconnected.id && !purged) {
              return new Response(JSON.stringify({ objective: purgedWhileDisconnected }), { status: 200 });
            }
            return new Response(JSON.stringify({ error: "unknown_objective" }), { status: 404 });
          }
          if (path.endsWith("/finished")) {
            return new Response(JSON.stringify({ objectives: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ objectives: [], launch: { available: true } }), { status: 200 });
        },
      },
      consoleEvents: {
        subscribe: (channel: string, handler: (payload: unknown) => void) => {
          eventHandlers.set(channel, handler);
          return () => { eventHandlers.delete(channel); };
        },
        onReconnect: (handler: () => void) => {
          reconnectHandlers.add(handler);
          return () => { reconnectHandlers.delete(handler); };
        },
      },
      consoleState: {
        getObjectiveRecords: () => [],
        getActiveObjectiveId: () => null,
        subscribe: () => () => undefined,
      },
      objectiveRecords: { focus: () => undefined },
      rail: { open: () => undefined },
    } as never);
    try {
      await loadObjective(archivedIncomplete.id);
      await loadObjective(purgedWhileDisconnected.id);
      expect(findAnyObjective(archivedIncomplete.id)?.title).toBe("보관된 미완료 목표");
      expect(findAnyObjective(purgedWhileDisconnected.id)?.title).toBe("단절 중 영구 삭제된 목표");
      expect(finishedObjectivesLoaded("comm-archive")).toBe(false);
      expect(finishedObjectives("comm-archive")).toEqual([]);

      // `/finished`는 완료 후 보관된 목표만 내려주므로 빈 배열이 와도 단건 조회해 둔 미완료 보관 목표는 유지된다.
      loadFinishedObjectives("comm-archive");
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(finishedObjectivesLoaded("comm-archive")).toBe(true);
      expect(finishedObjectives("comm-archive")).toEqual([]);
      expect(findAnyObjective(archivedIncomplete.id)?.id).toBe(archivedIncomplete.id);

      // 단절 중 영구 삭제된 보관 목표는 재연결 시 제거되고, 살아 있는 미완료 보관 목표는 유지된다.
      purged = true;
      for (const handler of reconnectHandlers) handler();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(findAnyObjective(purgedWhileDisconnected.id)).toBeNull();
      expect(findAnyObjective(archivedIncomplete.id)?.id).toBe(archivedIncomplete.id);

      // 실시간 영구 삭제 사건이 오면 단건 보관 캐시에서도 내려간다.
      eventHandlers.get("objective:purged")?.({ objectiveId: archivedIncomplete.id });
      expect(findAnyObjective(archivedIncomplete.id)).toBeNull();
    } finally {
      dispose();
    }
  });
});
