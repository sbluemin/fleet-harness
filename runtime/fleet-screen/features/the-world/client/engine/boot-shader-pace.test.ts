import { describe, expect, it } from "vitest";

import { createShaderPace, SHADERS_IN_FLIGHT_MAX, SHADERS_PER_FRAME_MIN, takeSubmittable } from "./boot-shader-pace.js";

/** 셰이더 `total`개를 넘기는 동안 프레임마다 넘긴 개수와 쓴 시간을 돌려준다. */
function run(total: number, options: { costMs: (index: number) => number; intervalMs?: number; compileFrames?: number }) {
  const { costMs, intervalMs = 16.7, compileFrames = 2 } = options;
  const pace = createShaderPace();
  const frames: { readonly count: number; readonly spent: number; readonly inFlight: number }[] = [];
  const finishing: number[] = [];
  let now = 0;
  let sent = 0;
  for (let frame = 0; sent < total && frame < 10_000; frame += 1) {
    const done = finishing.filter((at) => at <= frame).length;
    finishing.splice(0, done);
    const start = now;
    let count = 0;
    pace.beginFrame(now);
    while (sent < total && pace.canSubmit(now, finishing.length)) {
      const cost = costMs(sent);
      now += cost;
      pace.submitted(cost);
      finishing.push(frame + compileFrames);
      sent += 1;
      count += 1;
    }
    pace.endFrame();
    frames.push({ count, spent: now - start, inFlight: finishing.length });
    now = Math.max(now, start + intervalMs);
  }
  return frames;
}

describe("월드 진입 셰이더 속도", () => {
  it("넘기는 비용이 작으면 프레임을 훨씬 덜 쓴다", () => {
    const frames = run(280, { costMs: () => 0.4 });
    expect(frames[0]!.count).toBe(SHADERS_PER_FRAME_MIN);
    expect(frames.length).toBeLessThan(35);
  });

  it("넘기는 순간 멈추는 환경에서는 프레임당 처음 개수를 넘지 않는다", () => {
    const frames = run(60, { costMs: () => 40 });
    expect(Math.max(...frames.map((frame) => frame.count))).toBeLessThanOrEqual(SHADERS_PER_FRAME_MIN);
  });

  it("도중에 느려지면 그 프레임에서 멈추고 처음 개수로 돌아간다", () => {
    const frames = run(300, { costMs: (index) => (index >= 100 ? 30 : 0.2) });
    const firstSlow = frames.findIndex((frame) => frame.spent >= 30);
    expect(frames[firstSlow]!.spent).toBeLessThan(16 + 30 + 1);
    expect(frames.slice(firstSlow + 1).every((frame) => frame.count <= SHADERS_PER_FRAME_MIN)).toBe(true);
  });

  it("한 프레임에 간격의 절반보다 많이 쓰지 않는다", () => {
    const frames = run(280, { costMs: () => 1, intervalMs: 16.7 });
    expect(Math.max(...frames.map((frame) => frame.spent))).toBeLessThanOrEqual(16.7 / 2 + 1);
  });

  it("끝나기를 기다리는 셰이더가 상한을 넘지 않는다", () => {
    const frames = run(280, { costMs: () => 0.05, compileFrames: 40 });
    expect(Math.max(...frames.map((frame) => frame.inFlight))).toBeLessThanOrEqual(SHADERS_IN_FLIGHT_MAX);
  });
});

describe("재질을 나눠 쓰는 셰이더", () => {
  interface Item { readonly name: string; readonly materials: readonly number[] }
  const item = (name: string, ...materials: number[]): Item => ({ name, materials });
  const take = (waiting: Item[], ...busy: number[]): string | undefined =>
    takeSubmittable(waiting, ({ materials }) => materials, new Set(busy))?.name;

  it("앞선 것이 끝나지 않은 재질은 남기고 다음 것을 꺼낸다", () => {
    const waiting = [item("a", 1), item("b", 2), item("c", 1)];
    expect(take(waiting, 1)).toBe("b");
    expect(waiting.map(({ name }) => name)).toEqual(["a", "c"]);
    expect(take(waiting, 1)).toBeUndefined();
    expect(take(waiting)).toBe("a");
  });

  it("남긴 것과 재질이 겹치면 앞지르지 않는다", () => {
    const waiting = [item("둘 다", 1, 2), item("뒤", 2)];
    expect(take(waiting, 1)).toBeUndefined();
  });

  it("같은 재질만 이어져도 넘기는 시간을 모두 재서 프레임당 처음 개수를 넘지 않는다", () => {
    const waiting = Array.from({ length: 16 }, (_, i) => item(`v${i}`, 1));
    const busy = new Set<number>();
    const pace = createShaderPace();
    let now = 0;
    let measured = 0;
    for (let frame = 0; waiting.length > 0; frame += 1) {
      busy.clear();
      const start = now;
      let count = 0;
      pace.beginFrame(now);
      while (pace.canSubmit(now, busy.size)) {
        const next = takeSubmittable(waiting, ({ materials }) => materials, busy);
        if (!next) break;
        for (const id of next.materials) busy.add(id);
        now += 17.5;
        measured += 17.5;
        count += 1;
        pace.submitted(17.5);
      }
      pace.endFrame();
      expect(count).toBeLessThanOrEqual(SHADERS_PER_FRAME_MIN);
      expect(now - start).toBeLessThanOrEqual(35);
      now += 1;
    }
    expect(measured).toBe(280);
  });
});
