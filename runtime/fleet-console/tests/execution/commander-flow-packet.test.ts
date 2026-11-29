import { describe, expect, it } from "vitest";

import { packetKeyframes, pacedPathPoints, parseCubicPath } from "../../features/execution/client/agent/chat/group/commander-flow-packet.js";

describe("commander flow packet path", () => {
  it("reads the cubic wire path that the flow model draws", () => {
    expect(parseCubicPath("M 160 46 C 190 46, 178 66, 208 66")).toEqual([
      { x: 160, y: 46 },
      { x: 190, y: 46 },
      { x: 178, y: 66 },
      { x: 208, y: 66 },
    ]);
    expect(parseCubicPath("M 0 0 L 10 10")).toBeNull();
    expect(parseCubicPath("")).toBeNull();
  });

  it("starts and ends on the wire ends and moves at an even pace like animateMotion", () => {
    const pts = pacedPathPoints("M 160 46 C 214 46, 300 120, 354 120");
    expect(pts).not.toBeNull();
    const points = pts!;
    const last = points[points.length - 1]!;
    expect(points[0]).toEqual({ x: 160, y: 46 });
    expect(last.x).toBeCloseTo(354, 6);
    expect(last.y).toBeCloseTo(120, 6);
    const gaps = points.slice(1).map((p, i) => Math.hypot(p.x - points[i]!.x, p.y - points[i]!.y));
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    for (const gap of gaps) expect(Math.abs(gap - mean) / mean).toBeLessThan(0.02);
  });

  it("keeps the step count bounded for short and long wires", () => {
    expect(pacedPathPoints("M 0 0 C 1 0, 2 0, 3 0")).toHaveLength(9);
    expect(pacedPathPoints("M 0 0 C 30 0, 970 0, 1000 0")!.length).toBe(65);
  });

  it("emits translate keyframes", () => {
    const frames = packetKeyframes("M 160 46 C 190 46, 178 46, 208 46")!;
    expect(frames[0]).toEqual({ transform: "translate(160px, 46px)" });
    expect(frames[frames.length - 1]).toEqual({ transform: "translate(208px, 46px)" });
    expect(packetKeyframes("bogus")).toBeNull();
  });
});
