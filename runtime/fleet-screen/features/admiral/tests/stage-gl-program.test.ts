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

  it("asks for the blocking link status only after the driver has finished", async () => {
    frames();
    const { gl, asked } = fakeGl({ parallel: true, framesToFinish: 2 });
    expect(await linkStagePrograms(gl, [["", ""]], () => true)).toHaveLength(1);
    expect(asked).toEqual(["start", "extension", "done", "done", "done", "link"]);
  });

  it("prepares several programs one at a time in spare contexts before linking them where they are used", async () => {
    frames();
    const order: string[] = [];
    let running = 0;
    const getContext = vi.fn((_type: string, _attributes: unknown) => {
      expect(running).toBe(0);
      running += 1;
      const spare = fakeGl({ parallel: true, framesToFinish: 1 });
      const lose = { loseContext: () => { running -= 1; order.push(spare.asked.join(" ")); } };
      const ask = spare.gl.getExtension.bind(spare.gl);
      spare.gl.getExtension = ((name: string) => (name === "WEBGL_lose_context" ? lose : ask(name))) as typeof spare.gl.getExtension;
      return spare.gl;
    });
    vi.stubGlobal("document", { createElement: () => ({ getContext }) });
    const { gl, asked } = fakeGl({ parallel: true });
    expect(await linkStagePrograms(gl, [["", ""], ["", ""]], () => true)).toHaveLength(2);
    expect(order).toEqual(["start extension done done link", "start extension done done link"]);
    expect(getContext).toHaveBeenCalledWith("webgl2", { powerPreference: "high-performance" });
    expect(asked.slice(0, 3)).toEqual(["start", "start", "extension"]);
  });

  it("starts every program before enabling the extension, so Chromium keeps them all in its disk cache", async () => {
    frames();
    const { gl, asked } = fakeGl({ parallel: true });
    expect(await linkStagePrograms(gl, [["", ""], ["", ""], ["", ""]], () => true)).toHaveLength(3);
    expect(asked.slice(0, 4)).toEqual(["start", "start", "start", "extension"]);
    expect(asked.slice(4)).not.toContain("start");
  });

  it("waits as before without the extension, and reports a broken shader", async () => {
    const { gl, asked } = fakeGl({ parallel: false });
    expect(await linkStagePrograms(gl, [["", ""]], () => true)).toHaveLength(1);
    expect(asked).toEqual(["start", "extension", "link"]);
    await expect(linkStagePrograms(fakeGl({ parallel: false, linked: false }).gl, [["", ""]], () => true)).rejects.toThrow("bad");
  });

  it("stops and cleans up when the stage closes while preparing", async () => {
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
