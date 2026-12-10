import { describe, expect, it } from "vitest";

import { commodoreGroupMark, commodorePaletteWorking } from "../core/client/src/chrome/components/objective-search.js";
import type { CommodorePaletteGroup, ObjectiveSearchEntry } from "../core/client/src/integration/objective-search.js";
import type { ObjectiveActivityVisual } from "../features/execution/client/objective-activity.js";

const COMMODORE = "commodore-1";

function entry(objectiveId: string, activity: ObjectiveActivityVisual): ObjectiveSearchEntry {
  return {
    objectiveId,
    theaterId: null,
    theaterLabel: "",
    commodoreId: COMMODORE,
    type: "objective",
    objectiveRecordName: objectiveId,
    pluginId: null,
    activity,
    launchProvider: null,
  };
}

type GroupRow = ObjectiveSearchEntry | { readonly entry: ObjectiveSearchEntry; readonly context: boolean };

function group(...objectives: readonly GroupRow[]): CommodorePaletteGroup {
  return {
    commodoreId: COMMODORE,
    label: "Seed",
    current: false,
    rows: [
      { kind: "commodore", commodoreId: COMMODORE, label: "Seed", context: false },
      ...objectives.map((row) => "entry" in row
        ? { kind: "objective" as const, entry: row.entry, context: row.context }
        : { kind: "objective" as const, entry: row, context: false }),
    ],
  };
}

const NONE = new Set<string>();

/** 팔레트 사령관 행 문구가 읽는 값 — 행이 아바타와 같은 마크를 한 번 계산해 넘기는 그대로다. */
function rowStatus(paletteGroup: CommodorePaletteGroup, runPhase: string | null) {
  const mark = commodoreGroupMark(paletteGroup, NONE);
  return { mark, working: commodorePaletteWorking(mark, runPhase) };
}

describe("Cmd+K commodore row status", () => {
  it("is working while the commodore itself is in a turn, without changing the avatar", () => {
    expect(rowStatus(group(entry("o1", "idle")), "turn")).toEqual({ mark: "idle", working: true });
  });

  it("is working, like the row avatar, while a commander in the group is running and the commodore rests", () => {
    expect(rowStatus(group(entry("o1", "idle"), entry("o2", "running")), "idle")).toEqual({ mark: "running", working: true });
  });

  it("shows no status for an idle commodore", () => {
    expect(rowStatus(group(entry("o1", "idle")), "idle")).toEqual({ mark: "idle", working: false });
    expect(rowStatus(group(), null)).toEqual({ mark: "idle", working: false });
  });

  it("does not count awaiting or context rows as working", () => {
    expect(rowStatus(group(entry("o1", "awaiting")), "idle")).toEqual({ mark: "awaiting", working: false });
    expect(rowStatus(group({ entry: entry("o1", "running"), context: true }), "idle")).toEqual({ mark: "idle", working: false });
  });
});
