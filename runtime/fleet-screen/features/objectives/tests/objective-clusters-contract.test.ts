import fs from "node:fs";

import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { describe, expect, it } from "vitest";

import { clustersOf } from "../client/clusters.js";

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
});
