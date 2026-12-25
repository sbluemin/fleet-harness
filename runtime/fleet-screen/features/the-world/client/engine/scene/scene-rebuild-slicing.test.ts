import { describe, expect, it } from "vitest";

import { changedBounds, RebuildInputCollector, touchesAny } from "./scene-rebuild-diff.js";
import { createSliceJob } from "./scene-slice-job.js";

function inputs(...circles: readonly (readonly [key: string, x: number])[]) {
  const collector = new RebuildInputCollector();
  for (const [key, x] of circles) collector.addCircle(key, x, 0, 5);
  return collector.finish();
}

describe("partial world rebuild", () => {
  it("marks only the tiles reached by an added, removed, moved or duplicated input", () => {
    const before = inputs(["kept", 0], ["moved@100", 100], ["removed", 200], ["twice", 300], ["twice", 300]);
    const after = inputs(["kept", 0], ["moved@120", 120], ["added", 400], ["twice", 300]);
    const changed = changedBounds(before, after);
    const stale = [0, 100, 120, 200, 300, 400, 500].filter((x) => touchesAny(changed, x - 1, -1, x + 1, 1));
    expect(stale).toEqual([100, 120, 200, 300, 400]);
    expect(changedBounds(after, after)).toEqual([]);
  });

  it("drops an interrupted rebuild without finishing it and catches up when requests keep coming", () => {
    let now = 0;
    const log: string[] = [];
    function* work(name: string, steps: number): Generator<void, void> {
      try {
        for (let i = 0; i < steps; i += 1) {
          now += 4;
          yield;
        }
        log.push(`${name} done`);
      } finally {
        log.push(`${name} closed`);
      }
    }
    const job = createSliceJob();
    const framesFor = (): number => {
      let frames = 1;
      while (!job.step(() => now)) frames += 1;
      return frames;
    };

    job.start(work("first", 40), now);
    job.step(() => now);
    job.start(work("second", 40), now);
    expect(log).toEqual(["first closed"]);
    const relaxed = framesFor();
    expect(log).toEqual(["first closed", "second done", "second closed"]);
    expect(job.pending).toBe(false);

    job.start(work("third", 40), now);
    job.step(() => now);
    now += 1000;
    job.start(work("fourth", 40), now);
    expect(framesFor()).toBeLessThan(relaxed / 2);
  });
});
