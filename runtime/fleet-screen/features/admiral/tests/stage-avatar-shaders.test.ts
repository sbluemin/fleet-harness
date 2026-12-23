import { beforeEach, describe, expect, it, vi } from "vitest";

const sources = vi.hoisted(() => ({ list: [["v", "mongle"], ["v", "quaker"]] as (readonly [string, string])[] }));
const jobs = vi.hoisted(() => [] as { name: string; alive: () => boolean; finish: () => void }[]);

vi.mock("../../../foundation/ui/mongle-3d-renderer.js", () => ({
  unlinkedMongleShaders: () => ({ attributes: { powerPreference: "low-power" }, sources: sources.list }),
}));
vi.mock("../client/stage/gl-program.js", () => ({
  cacheStageProgram: (_attributes: unknown, source: readonly [string, string], alive: () => boolean) =>
    new Promise<void>((resolve) => { jobs.push({ name: source[1], alive, finish: resolve }); }),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const started = () => jobs.map((job) => job.name);

describe("avatar shaders", () => {
  let mod: typeof import("../client/stage/avatar-shaders.js");
  beforeEach(async () => {
    jobs.length = 0;
    sources.list = [["v", "mongle"], ["v", "quaker"]];
    vi.resetModules();
    mod = await import("../client/stage/avatar-shaders.js");
  });

  it("prepares one at a time while planning is chosen", async () => {
    mod.wantAvatarShaders();
    await settle();
    expect(started()).toEqual(["mongle"]);
    jobs[0]!.finish();
    await settle();
    expect(started()).toEqual(["mongle", "quaker"]);
  });

  it("finishes the current one, then waits for the harbor before the next", async () => {
    mod.wantAvatarShaders();
    await settle();
    const release = mod.holdAvatarShaders();
    expect(jobs[0]!.alive()).toBe(true);
    jobs[0]!.finish();
    await settle();
    expect(started()).toEqual(["mongle"]);
    release();
    release();
    await settle();
    expect(started()).toEqual(["mongle", "quaker"]);
  });

  it("starts nothing ahead of a harbor that opens at the same moment", async () => {
    mod.wantAvatarShaders();
    mod.holdAvatarShaders();
    await settle();
    expect(started()).toEqual([]);
  });

  it("stops when planning is given up, and starts over when it is chosen again", async () => {
    const stop = mod.wantAvatarShaders();
    await settle();
    stop();
    expect(jobs[0]!.alive()).toBe(false);
    jobs[0]!.finish();
    await settle();
    expect(started()).toEqual(["mongle"]);
    mod.wantAvatarShaders();
    await settle();
    expect(started()).toEqual(["mongle", "mongle"]);
  });

  it("skips shaders the avatars on screen have already linked", async () => {
    sources.list = [];
    mod.wantAvatarShaders();
    await settle();
    expect(started()).toEqual([]);
  });
});
