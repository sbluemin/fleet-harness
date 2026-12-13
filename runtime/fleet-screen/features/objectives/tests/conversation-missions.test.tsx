// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { objectiveConversation } from "../client/conversation.js";
import { upsertObjectiveLocally, removeObjectiveLocally } from "../client/objectives-state.js";
import { registerObjectiveDetailOpener, type OpenObjectiveDetailRequest } from "../client/unified-detail-nav.js";

it("keeps the open Commander conversation on its own live board and opens the updated mission", () => {
  const { beforeDone: board } = JSON.parse(readFileSync(resolve(__dirname, "../../../../fleet-protocol/features/objectives/shared/vectors/objective-clusters.json"), "utf8")) as { beforeDone: Objective };
  const host = document.createElement("div");
  const root = createRoot(host);
  const original = { ...board, missions: [] };
  const neighbor = { ...board, id: "neighbor" };
  let opened: OpenObjectiveDetailRequest | undefined;
  const unregister = registerObjectiveDetailOpener((request) => { opened = request; });
  try {
    upsertObjectiveLocally(original);
    const descriptor = objectiveConversation(original, () => "");
    act(() => root.render(descriptor.renderMissionGraph!("vertical", null, "en")));
    act(() => upsertObjectiveLocally(neighbor));
    expect(host.querySelector("[data-mission-id]")).toBeNull();
    // A board event, not a fresh conversation descriptor or a remount, reveals the missions.
    act(() => upsertObjectiveLocally(board));
    const missionId = board.missions[0]!.id;
    const node = host.querySelector<HTMLButtonElement>(`button[data-mission-id="${missionId}"]`);
    expect(node).not.toBeNull();
    act(() => node!.click());
    expect(opened).toMatchObject({ objectiveId: board.id, commodoreId: board.commodoreId, section: "missions", missionId });
  } finally {
    act(() => root.unmount());
    removeObjectiveLocally(board.id);
    removeObjectiveLocally(neighbor.id);
    unregister();
  }
});
