import type { RenderOutfit } from "../../the-world/shared/prop-outfit.js";
import { Color, Group, Matrix4, Mesh, PerspectiveCamera, ShaderMaterial, Vector3, Vector4 } from "three";
import { propLight, propShine } from "../../the-world/client/props/prop-finish.js";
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
  const program = gl.createProgram()!;
  for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    props.dispose();
    throw new Error("Could not link prop shader");
  }
  const matrix = gl.getUniformLocation(program, "model");
  const finish = gl.getUniformLocation(program, "finish");
  const plain = new Vector4(-1, 0, 0, 0);
  const dye = gl.getUniformLocation(program, "dye");
  const projection = gl.getUniformLocation(program, "vp");
  const meshes: { mesh: Mesh; paint: Vector4; pigment: Color; vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number }[] = [];
  root.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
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
        let visible = true;
        mesh.traverseAncestors(parent => { if (!parent.visible) visible = false; });
        if (!visible) continue;
        gl.uniform3f(dye, pigment.r, pigment.g, pigment.b);
        gl.uniform4f(finish, paint.x, paint.y, paint.z, paint.w);
        gl.uniformMatrix4fv(matrix, false, mesh.matrixWorld.elements);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, count);
      }
      gl.bindVertexArray(null);
    },
    dispose() {
      props.dispose();
      for (const { vao, buffer } of meshes) {
        gl.deleteVertexArray(vao);
        gl.deleteBuffer(buffer);
      }
      gl.deleteProgram(program);
    },
  };
}
