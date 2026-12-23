import { afterEach, describe, expect, it, vi } from "vitest";
import { linkStagePrograms } from "../client/stage/gl-program.js";

function fakeGl(options: { readonly parallel: boolean; readonly framesToFinish?: number; readonly linked?: boolean }) {
  let polls = 0;
  const asked: string[] = [];
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: "link",
    getSupportedExtensions: () => (options.parallel ? ["KHR_parallel_shader_compile"] : []),
    getContextAttributes: () => ({ powerPreference: "high-performance" }),
    getExtension: (name: string) => {
      if (name === "WEBGL_lose_context") return { loseContext: () => { asked.push("lose"); } };
      asked.push("extension");
      return options.parallel ? { COMPLETION_STATUS_KHR: "done" } : null;
    },
    createProgram: () => ({}), createShader: () => ({}),
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram: () => { asked.push("start"); }, flush() {},
    deleteShader() {}, deleteProgram: vi.fn(), isContextLost: () => false,
    getShaderInfoLog: () => "bad", getProgramInfoLog: () => "",
    getProgramParameter: (_program: unknown, name: string) => {
      asked.push(name);
      return name === "done" ? (polls += 1) > (options.framesToFinish ?? 0) : options.linked ?? true;
    },
  };
  return { gl: gl as unknown as WebGL2RenderingContext, asked, deleteProgram: gl.deleteProgram };
}

describe("linkStagePrograms", () => {
  afterEach(() => vi.unstubAllGlobals());
  const frames = () => vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));

  it("waits as before without the extension, and reports a broken shader", async () => {
    expect(await linkStagePrograms(fakeGl({ parallel: false }).gl, [["", ""]], () => true)).toHaveLength(1);
    await expect(linkStagePrograms(fakeGl({ parallel: false, linked: false }).gl, [["", ""]], () => true)).rejects.toThrow("bad");
  });

  it("never asks the blocking link status while preparing, and cleans up when the stage closes", async () => {
    frames();
    const { gl, asked, deleteProgram } = fakeGl({ parallel: true, framesToFinish: Infinity });
    let open = true;
    const linking = linkStagePrograms(gl, [["", ""]], () => open);
    open = false;
    expect(await linking).toBeNull();
    expect(asked).not.toContain("link");
    expect(deleteProgram).toHaveBeenCalledOnce();
  });
});
