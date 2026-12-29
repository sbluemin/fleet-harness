import { BufferAttribute, type BufferGeometry, Color, Group, MathUtils, Mesh } from "three";
import { disposeObjectTree } from "../../instanced-buckets.js";
import { loadNavalModel } from "../naval-base/load-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { SNOW, SNOW_SHADE } from "./alpine-geometry.js";
import { solidMesh } from "./alpine-mesh.js";
import { ALPINE_TILE_METRES, createAlpineSurfaceMaterial } from "./alpine-surfaces.js";
import { createDrawnGround } from "./alpine-trail-surface.js";
import { worldAsset } from "../../../world-assets.js";

/**
 * 들머리의 눈밭·바위·자갈과 산길 안쪽 비탈의 눈더미. 모델의 높이는 땅에서 잰 값이라 놓을 때 실제 땅에 앉힌다.
 * 돌과 그 위의 눈은 한 덩이가 기울지 않게 둘째 UV에 적힌 제 중심의 땅 높이를 쓴다.
 */
export function addFoothill(root: Group, ctx: RegionStageContext) {
  const group = new Group();
  root.add(group);
  const ground = createDrawnGround(ctx);
  let disposed = false;

  function seat(geometry: BufferGeometry, isSnow: boolean): void {
    const light = new Color(SNOW);
    const shade = new Color(SNOW_SHADE);
    const tint = new Color();
    const colors = geometry.getAttribute("color");
    const pos = geometry.getAttribute("position");
    const anchor = geometry.getAttribute("uv1");
    for (let i = 0; i < pos.count; i += 1) {
      // 들머리에서 말려 올라온 앞턱(B=0)은 1m 격자의 모서리를 따라 꺾이지 않게 연속 높이에 붙인다.
      const surface = isSnow && colors.getZ(i) === 0 ? ctx.groundHeight : ground;
      const y = anchor ? ctx.groundHeight(anchor.getX(i), anchor.getY(i)) : surface(pos.getX(i), pos.getZ(i));
      pos.setY(i, pos.getY(i) + y);
      // 눈은 색 대신 볕의 비율과 밑단의 접촉 그림자를 구워 두었다. 산길과 같은 두 색으로 칠한다.
      if (isSnow) {
        const contact = 1 - MathUtils.smoothstep(colors.getY(i), 0.62, 0.9);
        tint.lerpColors(shade, light, colors.getX(i)).multiplyScalar(1 - 0.1 * contact);
        colors.setXYZ(i, tint.r, tint.g, tint.b);
      }
    }
    geometry.deleteAttribute("uv1");
    if (!geometry.getAttribute("uv")) {
      const uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i += 1) {
        uv[i * 2] = pos.getX(i) / ALPINE_TILE_METRES.snow;
        uv[i * 2 + 1] = pos.getZ(i) / ALPINE_TILE_METRES.snow;
      }
      geometry.setAttribute("uv", new BufferAttribute(uv, 2));
    }
    if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
  }

  async function mount() {
    const { scene } = await loadNavalModel(worldAsset("regions/alpine/foothill.glb.gz"));
    if (disposed) {
      disposeObjectTree(scene);
      return;
    }
    const snow = createAlpineSurfaceMaterial("snow");
    // 비탈에 쌓인 눈은 아래 턱에서만 불투명하다. 양옆과 위쪽은 정점 알파로 땅에 스며든다.
    const drift = snow.clone();
    drift.transparent = true;
    drift.depthWrite = false;
    const rock = createAlpineSurfaceMaterial("rock");
    for (const [name, material, shadow] of [["Drift", drift, false], ["Cap", snow, true], ["Stone", rock, true]] as const) {
      const mesh = scene.getObjectByName(name);
      if (!(mesh instanceof Mesh)) throw new Error(`Missing alpine foothill mesh: ${name}`);
      mesh.material.dispose();
      seat(mesh.geometry, material !== rock);
      group.add(solidMesh(mesh.geometry, material, shadow));
    }
  }
  mount().catch((error: unknown) => {
    if (!disposed) console.warn("[the-world] Failed to load alpine foothill", error);
  });

  return () => {
    disposed = true;
  };
}
