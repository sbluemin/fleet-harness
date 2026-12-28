import type { RenderOutfit } from "../../the-world/shared/prop-outfit.js";
import { Color, Group, Matrix4, Mesh, PerspectiveCamera, ShaderMaterial, Vector3, Vector4 } from "three";
import { propLight, propShine } from "../../the-world/client/props/prop-finish.js";
import { isPropEffect } from "../../the-world/client/props/prop-effects.js";
import { PropAttachments } from "../../the-world/client/props/attachments.js";
import { ADMIRAL_PITCH, ADMIRAL_YAW, type AdmiralAnimRig } from "./admiral-3d-glsl.js";

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 color;
uniform mat4 model;
uniform mat4 vp;
out vec3 lit;
out vec3 localPos;
${propLight}
void main() {
  gl_Position = vp * model * vec4(position, 1.);
  vec3 n = normalize(mat3(model) * normal);
  localPos = position;
  lit = propLit(color, n);
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 lit;
in vec3 localPos;
${propShine}
out vec4 pixel;
void main() { pixel = vec4(propGlow(lit, localPos), 1.); }`;

// Effects use Three's shader names. Declare them here so both renderers compile the same source.
const effectVertex = `#version 300 es
#define varying out
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec2 uv;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
`;
const effectFragment = `#version 300 es
precision highp float;
#define varying in
out vec4 pixel;
#define gl_FragColor pixel
vec3 sceneColor(vec3 display) { return display; }
`;

function link(gl: WebGL2RenderingContext, sources: readonly [string, string]) {
  const program = gl.createProgram()!;
  sources.forEach((code, i) => {
    const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  });
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

interface EffectMesh {
  mesh: Mesh;
  material: ShaderMaterial;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number;
}

function prepareEffect(gl: WebGL2RenderingContext, mesh: Mesh, programs: Map<string, WebGLProgram | null>): EffectMesh | null {
  const material = mesh.material as ShaderMaterial;
  const key = material.vertexShader + material.fragmentShader;
  if (!programs.has(key)) {
    programs.set(key, link(gl, [effectVertex + material.vertexShader, effectFragment + material.fragmentShader]));
  }
  // A signature that fails to compile here leaves the accessory itself visible.
  const program = programs.get(key);
  if (!program) return null;
  const g = mesh.geometry;
  const vao = gl.createVertexArray()!;
  const buffers: WebGLBuffer[] = [];
  gl.bindVertexArray(vao);
  const count = g.index?.count ?? g.getAttribute("position").count;
  (["position", "normal", "uv"] as const).forEach((name, slot) => {
    const attribute = g.getAttribute(name);
    if (!attribute) return;
    const size = attribute.itemSize;
    const data = new Float32Array(count * size);
    for (let i = 0; i < count; i++) {
      const k = g.index?.getX(i) ?? i;
      for (let c = 0; c < size; c++) data[i * size + c] = attribute.getComponent(k, c);
    }
    const buffer = gl.createBuffer()!;
    buffers.push(buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(slot);
    gl.vertexAttribPointer(slot, size, gl.FLOAT, false, 0, 0);
  });
  return { mesh, material, program, vao, buffers, count };
}

function visible(mesh: Mesh) {
  let shown = mesh.visible;
  mesh.traverseAncestors(parent => { if (!parent.visible) shown = false; });
  return shown;
}

function drawEffects(gl: WebGL2RenderingContext, effects: readonly EffectMesh[], camera: PerspectiveCamera, view: Matrix4) {
  gl.enable(gl.BLEND);
  gl.depthMask(false);
  for (const { mesh, material, program, vao, count } of effects) {
    if (!visible(mesh)) continue;
    gl.useProgram(program);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "projectionMatrix"), false, camera.projectionMatrix.elements);
    gl.uniformMatrix4fv(gl.getUniformLocation(program, "modelViewMatrix"), false,
      view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld).elements);
    for (const [name, { value }] of Object.entries(material.uniforms)) {
      const at = gl.getUniformLocation(program, name);
      if (typeof value === "number") gl.uniform1f(at, value);
      else if (value instanceof Vector4) gl.uniform4f(at, value.x, value.y, value.z, value.w);
      else if (value instanceof Vector3) gl.uniform3f(at, value.x, value.y, value.z);
    }
    gl.bindVertexArray(vao);
    // The atlas keeps straight alpha. Give empty pixels the effect's color before blending its opacity.
    gl.blendFuncSeparate(gl.ONE_MINUS_DST_ALPHA, gl.DST_ALPHA, gl.ZERO, gl.ONE);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
}

// Use the avatar atlas itself, so the live frame and cached frames use identical depth and pose.
export async function createPropPainter(gl: WebGL2RenderingContext, outfit: RenderOutfit) {
  const root = new Group();
  const props = new PropAttachments(root, 1, .49, "admiral", 1);
  await props.set(outfit);

  const camera = new PerspectiveCamera(2 * Math.atan(.96 / 2.55) * 180 / Math.PI, 1, 1, 8);
  camera.zoom = .625;
  camera.updateProjectionMatrix();
  camera.rotation.set(-ADMIRAL_PITCH, ADMIRAL_YAW, 0, "YXZ");
  camera.position.set(0, 0, 3.38).applyQuaternion(camera.quaternion);
  camera.position.y += .11;
  camera.updateMatrixWorld();
  const vp = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const program = link(gl, [vertex, fragment]);
  if (!program) {
    props.dispose();
    throw new Error("Could not link prop shader");
  }
  const matrix = gl.getUniformLocation(program, "model");
  const finish = gl.getUniformLocation(program, "finish");
  const plain = new Vector4(-1, 0, 0, 0);
  const dye = gl.getUniformLocation(program, "dye");
  const projection = gl.getUniformLocation(program, "vp");
  const meshes: { mesh: Mesh; paint: Vector4; pigment: Color; vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number }[] = [];
  const programs = new Map<string, WebGLProgram | null>();
  const effects: EffectMesh[] = [];
  const view = new Matrix4();
  root.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
    if (isPropEffect(mesh.material)) {
      const effect = prepareEffect(gl, mesh, programs);
      if (effect) effects.push(effect);
      return;
    }
    const g = mesh.geometry;
    const pos = g.getAttribute("position");
    const normal = g.getAttribute("normal");
    const tint = g.getAttribute("color");
    const base = mesh.material.color;
    const count = g.index?.count ?? pos.count;
    const data = new Float32Array(count * 9);
    for (let i = 0; i < count; i++) {
      const k = g.index?.getX(i) ?? i;
      data.set([pos.getX(k), pos.getY(k), pos.getZ(k), normal.getX(k), normal.getY(k), normal.getZ(k),
        (tint?.getX(k) ?? 1) * (base?.r ?? 1), (tint?.getY(k) ?? 1) * (base?.g ?? 1),
        (tint?.getZ(k) ?? 1) * (base?.b ?? 1)], i * 9);
    }
    const vao = gl.createVertexArray()!;
    const buffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, 12 * i);
    }
    const paint = mesh.material instanceof ShaderMaterial ? mesh.material.uniforms.finish!.value : plain;
    const pigment = mesh.material instanceof ShaderMaterial ? mesh.material.uniforms.dye!.value : new Color();
    meshes.push({ mesh, paint, pigment, vao, buffer, count });
  });
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER, null);
  const origin = new Vector3();
  const offset = new Vector4();
  const stretch = new Vector4();
  return {
    head: props.has("head"),
    back: props.has("back"),
    draw(r: AdmiralAnimRig, time: number, loop: number) {
      props.update(origin, 0, offset.set(r.offX, r.offY, r.offZ, r.roll),
        stretch.set(r.scaleX, r.scaleY, r.scaleZ, r.yawAdd), r.pitchAdd, r.hatBounce, time, 0, 0, false, undefined, undefined, loop);
      props.showPortraitStep(r.offY);
      root.updateMatrixWorld();
      gl.useProgram(program);
      gl.uniformMatrix4fv(projection, false, vp.elements);
      for (const { mesh, paint, pigment, vao, count } of meshes) {
        if (!visible(mesh)) continue;
        gl.uniform3f(dye, pigment.r, pigment.g, pigment.b);
        gl.uniform4f(finish, paint.x, paint.y, paint.z, paint.w);
        gl.uniformMatrix4fv(matrix, false, mesh.matrixWorld.elements);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, count);
      }
      if (effects.length) drawEffects(gl, effects, camera, view);
      gl.bindVertexArray(null);
    },
    dispose() {
      props.dispose();
      for (const { vao, buffer } of meshes) {
        gl.deleteVertexArray(vao);
        gl.deleteBuffer(buffer);
      }
      for (const { vao, buffers } of effects) {
        gl.deleteVertexArray(vao);
        for (const buffer of buffers) gl.deleteBuffer(buffer);
      }
      for (const effect of programs.values()) if (effect) gl.deleteProgram(effect);
      gl.deleteProgram(program);
    },
  };
}
