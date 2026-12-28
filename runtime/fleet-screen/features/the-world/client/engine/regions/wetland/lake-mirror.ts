import {
  Color, DoubleSide, Group, HalfFloatType, InstancedMesh, Matrix4, Mesh, Object3D, PerspectiveCamera, Scene,
  ShaderMaterial, Vector3, WebGLRenderTarget, type BufferGeometry, type Camera, type WebGLRenderer,
} from "three";
import { createPaintKit } from "../harbor/harbor-paint.js";
import { mountLandmarkModel } from "../landmark-model.js";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { withTree } from "../region-tree-loader.js";
import { skyline } from "./boardwalk.js";
import { leafAtlas } from "./marsh-materials.js";
import { HALL, WATER, YAW, columns, deckY, lamps, willows } from "./marsh-layout.js";

const WIDTH = 640;
const HEIGHT = 400;

const vertexShader = /* glsl */ `
uniform vec3 uSunDir;
varying vec3 vTint, vAt;
varying vec2 vUv;
void main() {
  mat4 place = modelMatrix;
  vTint = color.rgb;
  #ifdef USE_INSTANCING
    place = place * instanceMatrix;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vTint *= instanceColor.rgb;
  #endif
  vec4 at = place * vec4(position, 1.0);
  vec3 n = normalize(mat3(place) * normal);
  vTint *= 0.5 + 0.55 * max(0.0, dot(n, normalize(uSunDir))) + 0.16 * n.y;
  vAt = at.xyz;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * at;
}
`;

const fragmentShader = /* glsl */ `
uniform sampler2D uLeaves;
uniform float uLeaf, uGlow, uNight, uSnow;
varying vec3 vTint, vAt;
varying vec2 vUv;
void main() {
  if (vAt.y < ${WATER.toFixed(2)}) discard;
  vec3 col = vTint;
  if (uLeaf > 0.5) {
    vec4 leaf = texture2D(uLeaves, vUv);
    if (leaf.a < 0.28) discard;
    col *= leaf.rgb;
  }
  col = mix(col, vec3(dot(col, vec3(0.3, 0.6, 0.1))) * 0.7 + 0.2, uSnow * 0.5);
  col *= mix(vec3(1.0), vec3(0.10, 0.15, 0.25), smoothstep(0.3, 0.9, uNight));
  col += uGlow * vec3(1.0, 0.46, 0.10) * (0.12 + 1.5 * smoothstep(0.12, 0.62, uNight));
  gl_FragColor = vec4(col, 1.0);
}
`;

/**
 * A small mirrored view of the far silhouettes. It reuses their low meshes in a private scene, so the lake
 * reflects the pavilion, willows and lanterns for a handful of draws and never renders the world twice.
 */
export function createLakeMirror(ctx: RegionStageContext) {
  const uSunDir = { value: new Vector3(0, 1, 0) };
  const atlas = leafAtlas();
  const target = new WebGLRenderTarget(WIDTH, HEIGHT, { type: HalfFloatType });
  const matrix = new Matrix4();
  const camera = new PerspectiveCamera();
  const scene = new Scene();
  const root = new Group();
  root.rotation.y = YAW;
  root.position.set(ctx.placement.x, 0, ctx.placement.z);
  scene.add(root);

  function flat(leaf: number, glow: number): ShaderMaterial {
    return new ShaderMaterial({
      vertexColors: true,
      side: DoubleSide,
      uniforms: {
        uSunDir, uNight: ctx.uniforms.uNight, uSnow: ctx.uniforms.uSnow,
        uLeaves: { value: atlas }, uLeaf: { value: leaf }, uGlow: { value: glow },
      },
      vertexShader,
      fragmentShader,
    });
  }
  const solid = flat(0, 0);
  const leaves = flat(1, 0);
  const lit = flat(0, 1);
  const owned: BufferGeometry[] = [];

  const deck = createPaintKit();
  skyline(deck);
  const lights = createPaintKit();
  for (const { u, v } of lamps) {
    deck.cylinder(0x8a5233, [u, deckY(u) + 0.8, v], 0.2, 0.2, 1.8, 5);
    deck.cone(0x2f6f96, [u, deckY(u) + 3.1, v], 0.6, 0.5, 6);
    lights.ball(0xffb347, [u, deckY(u) + 2.36, v], [0.88, 1, 0.88], 6);
  }
  for (const { angle } of columns) {
    lights.ball(0xffb347, [HALL.u + Math.cos(angle) * 8.25, 5.42, HALL.v + Math.sin(angle) * 8.25], [0.88, 1, 0.88], 6);
  }
  for (const [kit, material] of [[deck, solid], [lights, lit]] as const) {
    const geometry = kit.build();
    owned.push(geometry);
    root.add(new Mesh(geometry, material));
  }

  mountLandmarkModel(ctx, root, (model) => {
    const hall = model.getObjectByName("LotusFar");
    if (!(hall instanceof Mesh)) return;
    const mesh = new Mesh(hall.geometry, solid);
    mesh.position.set(HALL.u, 0, HALL.v);
    root.add(mesh);
  }, true);
  withTree(root, "wetland-willow-far", ({ trunk, crown }) => {
    const pose = new Object3D();
    const tint = new Color(0xe8f7cf);
    for (const [geometry, material] of [[trunk, solid], [crown, leaves]] as const) {
      if (!geometry) continue;
      const mesh = new InstancedMesh(geometry, material, willows.length);
      willows.forEach(({ x, z, u, v, yaw, scale }, i) => {
        pose.position.set(u, Math.max(WATER, ctx.groundHeight(x, z)), v);
        pose.rotation.y = yaw;
        pose.scale.setScalar(scale);
        pose.updateMatrix();
        mesh.setMatrixAt(i, pose.matrix);
        mesh.setColorAt(i, tint);
      });
      mesh.computeBoundingSphere();
      root.add(mesh);
    }
  });

  const eye = new Vector3();
  const ahead = new Vector3();
  const up = new Vector3();
  const clear = new Color();
  let stale = false;

  function render(renderer: WebGLRenderer, view: Camera): void {
    // Later passes of the same frame reuse this image.
    if (!stale || !(view instanceof PerspectiveCamera)) return;
    eye.setFromMatrixPosition(view.matrixWorld);
    if (eye.y <= WATER) return;
    stale = false;
    view.getWorldDirection(ahead);
    up.setFromMatrixColumn(view.matrixWorld, 1);
    ahead.add(eye);
    eye.y = 2 * WATER - eye.y;
    ahead.y = 2 * WATER - ahead.y;
    camera.position.copy(eye);
    camera.up.set(up.x, -up.y, up.z);
    camera.lookAt(ahead);
    camera.updateMatrixWorld();
    camera.projectionMatrix.copy(view.projectionMatrix);
    camera.projectionMatrixInverse.copy(view.projectionMatrixInverse);
    matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);

    const before = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.getClearColor(clear);
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setClearColor(clear, alpha);
    renderer.shadowMap.autoUpdate = shadows;
    renderer.setRenderTarget(before);
  }

  return {
    texture: target.texture,
    matrix,
    render,
    /** Returns how strongly the lake may use the image from this distance. */
    update(frame: RegionFrame): number {
      const strength = 1 - Math.min(1, Math.max(0, (frame.edgeDistance - 12) / 24));
      stale = strength > 0 && frame.snow < 0.9;
      uSunDir.value.copy(frame.sunDir);
      return strength;
    },
    dispose() {
      target.dispose();
      atlas.dispose();
      for (const geometry of owned) geometry.dispose();
      for (const material of [solid, leaves, lit]) material.dispose();
    },
  };
}
