import {
  isValidWorldActivityId,
  MAX_ACTIVITY_NOTE_LEN,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { describe, expect, it } from "vitest";

import {
  CONSTELLATION_SEASONS,
  makeConstellationNoteId,
  MAX_CONSTELLATION_EDGES,
  MAX_CONSTELLATION_NAME_LEN,
  parseConstellationNote,
  SEASONAL_SKIES,
  serializeConstellationNote,
  toggleEdgeInList,
  type ConstellationEdge,
} from "./constellation-data.js";

describe("constellation note serialization boundary", () => {
  it("stays within MAX_ACTIVITY_NOTE_LEN and round-trips with maximum edges and maximum name length", () => {
    const maxName = "가".repeat(MAX_CONSTELLATION_NAME_LEN + 10);

    for (const season of CONSTELLATION_SEASONS) {
      const stars = SEASONAL_SKIES[season].stars;
      let edges: readonly ConstellationEdge[] = [];
      for (let i = 0; i < stars.length; i += 1) {
        for (let j = i + 1; j < stars.length; j += 1) {
          edges = toggleEdgeInList(edges, i, j);
        }
      }

      expect(edges.length).toBe(MAX_CONSTELLATION_EDGES);

      const encoded = serializeConstellationNote(maxName, edges);
      expect(encoded).not.toBeNull();
      expect(encoded!.length).toBeLessThanOrEqual(MAX_ACTIVITY_NOTE_LEN);

      const noteId = makeConstellationNoteId(season, 4);
      expect(isValidWorldActivityId(noteId)).toBe(true);

      const parsed = parseConstellationNote(noteId, encoded!);
      expect(parsed).not.toBeNull();
      expect(parsed!.name.length).toBe(MAX_CONSTELLATION_NAME_LEN);
      expect(parsed!.edges).toEqual(edges);
    }
  });
});
