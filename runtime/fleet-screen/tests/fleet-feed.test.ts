import { describe, expect, it } from "vitest";

import { foldFleetFeed, type FleetFeedEntry } from "../features/fleet-feed/shared/feed.js";

const said = (id: string, at: number, to: string, text = "이어서 해 줘"): FleetFeedEntry => ({
  id, at, text, channel: "chat", kind: "player", actorId: "me", actorName: "나", actorRole: "commodore", actorTone: "amber",
  recipients: [{ kind: "commodore", commodoreId: to, name: to }],
});

describe("foldFleetFeed", () => {
  it("shows one call to several people once and names everyone who heard it", () => {
    const rows = foldFleetFeed([said("a", 1_000, "보리"), said("b", 1_200, "도리"), said("c", 1_300, "토리")]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.recipients?.map(({ name }) => name)).toEqual(["보리", "도리", "토리"]);
  });

  it("keeps the same words said again to the same person", () => {
    const rows = foldFleetFeed([said("a", 1_000, "보리"), said("b", 6_000, "보리"), said("c", 6_100, "도리")]);
    expect(rows.map(({ id, recipients }) => [id, recipients?.map(({ name }) => name)])).toEqual([["a", ["보리"]], ["b", ["보리", "도리"]]]);
  });

  it("keeps the same words apart once the moment has passed", () => {
    expect(foldFleetFeed([said("a", 1_000, "보리"), said("b", 20_000, "도리")])).toHaveLength(2);
  });
});
