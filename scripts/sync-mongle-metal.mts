// Offline adapter for the common shader subset. Only the stage interface changes: the
// ray marcher, materials, expressions and motion functions compile as-is on Metal.
import { VERT_SRC } from "../assets/mongle/vertex.mts";
import { buildFragSrc } from "../assets/mongle/fragment.mts";

function fields(source: string, qualifier: string) {
  const declaration = new RegExp(`^${qualifier} (?:highp )?(\\w+)\\s+(\\w+);`, "gm");
  return Array.from(source.matchAll(declaration), ([, type, name]) => [name!, type!] as const);
}

function stage(source: string) {
  return source.replace(/^#version .*|^precision .*|^(?:flat )?(?:uniform|in|out) .*$/gm, "")
    .replace("void main()", "void run()")
    .trim();
}

export function metalSource() {
  const frag = buildFragSrc(false).replace("#define IS_QUAKER 0", "");
  if (frag !== buildFragSrc(true).replace("#define IS_QUAKER 1", "")) {
    throw new Error("Metal selects the Quaker variant with an IS_QUAKER compile macro");
  }
  // Declaration order is the Swift buffer layout. Shared uniforms must agree across stages.
  const uniforms = new Map<string, string>();
  for (const [name, type] of fields(`${frag}\n${VERT_SRC}`, "uniform")) {
    if (uniforms.has(name) && uniforms.get(name) !== type) throw new Error(`Conflicting uniform ${name}`);
    uniforms.set(name, type);
  }
  const varying = fields(VERT_SRC, "flat out");
  if (JSON.stringify(varying) !== JSON.stringify(fields(frag, "flat in"))) {
    throw new Error("Mongle vertex and fragment interfaces differ");
  }
  const vertex = stage(VERT_SRC)
    .replace(/const vec2 P\[3\] = vec2\[3\]\((.*)\);/, "")
    .replace("vec2 p = P[gl_VertexID];", "vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);")
    .replace(/const float (GLSL_\w+) = ([\d.]+);/g, "#define $1 $2");

  return `// Generated from assets/mongle by scripts/sync-mongle.mts. Do not edit.
#include <metal_stdlib>
using namespace metal;
#define vec2 float2
#define vec3 float3
#define vec4 float4
#define mat2 float2x2
struct Uniforms {
${Array.from(uniforms, ([name, type]) => `  ${type} ${name};`).join("\n")}
};
struct Raster {
  vec4 position [[position]];
  vec2 vUv;
${varying.map(([name, type]) => `  ${type} ${name} [[flat]];`).join("\n")}
};
${Array.from(uniforms.keys(), name => `#define ${name} u.${name}`).join("\n")}
${["vUv", ...varying.map(([name]) => name)].map(name => `#define ${name} io.${name}`).join("\n")}
#define gl_Position io.position

struct Vertex {
  Uniforms u;
  uint gl_VertexID;
  Raster io;
${vertex}
};
vertex Raster vertexMain(uint idx [[vertex_id]], constant Uniforms &uniforms [[buffer(0)]]) {
  Vertex v = {uniforms, idx, {}};
  v.run();
  return v.io;
}
struct Pixel {
  Uniforms u;
  Raster io;
  vec4 gl_FragCoord;
  vec4 fragColor;
${stage(frag)}
};
fragment vec4 fragmentMain(Raster input [[stage_in]], constant Uniforms &uniforms [[buffer(0)]]) {
  Pixel p = {uniforms, input, input.position, {}};
  // Top-left Metal coordinates. uFragOffset.y holds the top of the virtual GL canvas.
  p.gl_FragCoord.y = -input.position.y;
  p.run();
  return p.fragColor;
}
`;
}
