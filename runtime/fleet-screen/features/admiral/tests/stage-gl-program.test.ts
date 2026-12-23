import { afterEach, describe, expect, it, vi } from "vitest";
import { linkStageProgram } from "../client/stage/gl-program.js";

function fakeGl(options: { readonly parallel: boolean; readonly framesToFinish?: number; readonly linked?: boolean }) {
  let polls = 0;
  const asked: string[] = [];
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: "link",
    getExtension: () => (options.parallel ? { COMPLETION_STATUS_KHR: "done" } : null),
    createProgram: () => ({}), createShader: () => ({}),
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {}, flush() {},
    deleteShader() {}, deleteProgram: vi.fn(), isContextLost: () => false,
    getShaderInfoLog: () => "bad", getProgramInfoLog: () => "",
    getProgramParameter: (_program: unknown, name: string) => {
      asked.push(name);
      return name === "done" ? (polls += 1) > (options.framesToFinish ?? 0) : options.linked ?? true;
    },
  };
  return { gl: gl as unknown as WebGL2RenderingContext, asked, deleteProgram: gl.deleteProgram };
}

describe("linkStageProgram", () => {
  afterEach(() => vi.unstubAllGlobals());
  const frames = () => vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));

  it("asks for the blocking link status only after the driver has finished", async () => {
    frames();
    const { gl, asked } = fakeGl({ parallel: true, framesToFinish: 2 });
    expect(await linkStageProgram(gl, "", "", () => true)).not.toBeNull();
    expect(asked).toEqual(["done", "done", "done", "link"]);
  });

  it("waits as before without the extension, and reports a broken shader", async () => {
    const { gl, asked } = fakeGl({ parallel: false });
    expect(await linkStageProgram(gl, "", "", () => true)).not.toBeNull();
    expect(asked).toEqual(["link"]);
    await expect(linkStageProgram(fakeGl({ parallel: false, linked: false }).gl, "", "", () => true)).rejects.toThrow("bad");
  });

  it("stops and cleans up when the stage closes while preparing", async () => {
    frames();
    const { gl, asked, deleteProgram } = fakeGl({ parallel: true, framesToFinish: Infinity });
    let open = true;
    const linking = linkStageProgram(gl, "", "", () => open);
    open = false;
    expect(await linking).toBeNull();
    expect(asked).not.toContain("link");
    expect(deleteProgram).toHaveBeenCalledOnce();
  });
});
