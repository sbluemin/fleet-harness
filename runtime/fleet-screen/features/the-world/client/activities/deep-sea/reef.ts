import { Group, InstancedMesh, Mesh, MeshBasicMaterial, Object3D } from "three";
import { brookLifeGeometry } from "../../engine/brook-life-models.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { worldAsset } from "../../world-assets.js";
import { bubbleMaterial, jellyMaterial } from "./plankton.js";

/** The camera, the swimming lane and the Blender sea floor share the same grade. */
export const descent = (distance: number) => -.28 * distance;
export const treasures = [
  { x: -1.37, z: 8 },
  { x: 1.31, z: 30 },
  { x: -1.33, z: 55 },
] as const;

export async function createReef() {
  const { scene } = await loadNavalModel(worldAsset("activities/deep-sea/ocean.glb.gz"));
  const paint = new MeshBasicMaterial({ vertexColors: true, fog: false });
  // Bake side lighting into the vertex paint, independent of the sky above the water.
  // Turquoise shafts fade with distance to soften the edges of the submerged room.
  const clock = { value: 0 };
  paint.onBeforeCompile = shader => {
    shader.uniforms.reefTime = clock;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
      varying vec3 reefPoint;
      varying float reefShade;`).replace("#include <project_vertex>", `#include <project_vertex>
        reefPoint = (modelMatrix * vec4(transformed, 1.)).xyz;
        vec3 reefNormal = normalize(mat3(modelMatrix) * normal);
        reefShade = .75 + .35 * dot(reefNormal, vec3(.35, .88, -.31));`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
      varying vec3 reefPoint;
      varying float reefShade;
      uniform float reefTime;`).replace("#include <color_fragment>", `#include <color_fragment>
        vec2 p = reefPoint.xz + reefPoint.y * vec2(.28, .15);
        float swell = sin(p.x * 1.7 + sin(p.y + reefTime)) + sin(p.y * 2. + cos(p.x - reefTime * .68));
        float ray = 1. - smoothstep(.01, .18, abs(swell));
        float depth = smoothstep(34., 50., -cameraPosition.y);
        vec3 haze = mix(vec3(.016,.33,.47),vec3(.052,.065,.26),depth);
        float fogAmount = smoothstep(8., 44., length(reefPoint - cameraPosition));
        diffuseColor.rgb *= reefShade + .17 * ray;
        diffuseColor.rgb = mix(diffuseColor.rgb, haze, .75 * fogAmount);`);
  };
  scene.traverse(node => {
    if (!(node instanceof Mesh)) return;
    if (!Array.isArray(node.material)) node.material.dispose();
    node.material = paint;
  });
  const marker = scene.getObjectByName("Treasure");
  const bubble = scene.getObjectByName("Bubble");
  const jelly = scene.getObjectByName("Jelly");
  if (!(marker instanceof Mesh && bubble instanceof Mesh && jelly instanceof Mesh)) {
    disposeObjectTree(scene);
    throw new Error("Incomplete reef");
  }
  const gems = treasures.map(({ x, z }, i) => {
    const gem = i ? marker.clone() : marker;
    if (i) scene.add(gem);
    gem.position.set(x, descent(z) + .34, z);
    return gem;
  });
  const shoal = (["lotus_bream", "sail_damsel", "sailfish", "foam_snapper", "anchor_tuna"] as const).map((id, i) => {
    const body = new Group();
    const tail = new Mesh(brookLifeGeometry(`tail-${id}`), paint);
    tail.position.z = -.31;
    body.add(new Mesh(brookLifeGeometry(`fish-${id}`), paint), tail);
    body.scale.setScalar(i === 2 ? 2.15 : 1.55);
    scene.add(body);
    return { body, tail };
  });
  jelly.material = jellyMaterial(clock);
  const jellies = [jelly, jelly.clone(), jelly.clone(), jelly.clone(), jelly.clone()];
  scene.add(...jellies.slice(1));
  const bubbles = new InstancedMesh(bubble.geometry, bubbleMaterial(), 84);
  bubble.visible = false;
  bubbles.frustumCulled = false;
  scene.add(bubbles);
  const transform = new Object3D();
  return {
    scene,
    update(t: number, available: readonly boolean[]) {
      clock.value = t;
      for (const [i, gem] of gems.entries()) {
        gem.visible = !!available[i];
        gem.rotation.y = t * 1.66;
        gem.position.y = descent(gem.position.z) + .38 + Math.sin(t * 2.3) * .1;
      }
      for (const [i, { body, tail }] of shoal.entries()) {
        const a = t * (.56 + i * .037) + i * 2.2;
        const z = 6 + i * 8.6 + Math.cos(a) * 1.8;
        body.position.set(3.28 * Math.sin(a), descent(z) + 1.4 + Math.sin(2 * a) * .62, z);
        body.rotation.y = Math.atan2(3.28 * Math.cos(a), -1.8 * Math.sin(a));
        tail.rotation.y = Math.sin(t * 7 + i) * .48;
      }
      for (const [i, medusa] of jellies.entries()) {
        const z = 47 + i * 4;
        const side = i % 2 ? 1 : -1;
        const pulse = Math.sin(t * 2 + i);
        const width = 1 - pulse * .055;
        medusa.position.set(side * (3.64 + .26 * Math.sin(t * .43 + i)), descent(z) + 1.83 + Math.cos(t + i) * .48, z);
        medusa.scale.set(width, 1.05 + pulse * .11, width);
      }
      for (let i = 0; i < bubbles.count; ++i) {
        const z = (i * 19.42) % 68;
        transform.position.set(4.8 * Math.sin(i * 23) + Math.sin(t + i) * .2, descent(z) - 2.2 + (t + i * .59) % 7, z);
        transform.scale.setScalar(.56 + (i % 7) * .16);
        transform.updateMatrix();
        bubbles.setMatrixAt(i, transform.matrix);
      }
      bubbles.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      scene.removeFromParent();
      for (const { body, tail } of shoal) {
        body.traverse(node => { if (node instanceof Mesh) node.geometry.dispose(); });
        tail.removeFromParent();
        body.removeFromParent();
      }
      bubbles.dispose();
      disposeObjectTree(scene);
    },
  };
}
