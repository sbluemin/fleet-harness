import { BoxGeometry, DoubleSide, Group, LOD, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace, TextureLoader, type Texture } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { loadNavalModel } from "../load-model.js";
import { createLighthouseBeam } from "../../harbor/harbor-lighthouse.js";
import { disposeObjectTree } from "../../../instanced-buckets.js";
import { NAVAL_BASE_LAYOUT as layout } from "../layout.js";
import { acquireNavalMaterials, type NavalMaterials } from "../materials.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { batchHorizon } from "./horizon.js";
import { terraceRails, works, watch } from "./index.js";

// 마감석 윗면은 보행 판정보다 18mm 높다.
const finishOffset = 0.018;
const { signalTower: tower, slipway: ramp, shipyard: yard, supplyPort: depot, dryDock: dock, submarinePier: pen } = layout;
function applySurfaces(model: Group, materials: NavalMaterials, night: { value: number }, decals: { marks: Texture; tide: Texture; wet: Texture }) {
  const finishes = new Map<MeshStandardMaterial, MeshStandardMaterial>();
  model.traverse(part => {
    if (!(part instanceof Mesh) || !(part.material instanceof MeshStandardMaterial)) return;
    const source = part.material;
    const key = source.name;
    if (key === "marks" || key === "tide" || key === "wet") {
      source.map = decals[key];
      if (key !== "marks") {
        source.transparent = true;
        source.depthWrite = false;
        source.roughness = key === "wet" ? 0.18 : 0.65;
        source.polygonOffset = true;
        source.polygonOffsetFactor = -1;
        part.renderOrder = key === "wet" ? 2 : 1;
      }
      return;
    }
    if (key === "kelp") {
      source.color.setHex(0x4f7755);
      source.side = DoubleSide;
      return;
    }
    // "paint"는 강철의 요철과 거칠기를 쓰고 색은 정점색(COLOR_0)으로만 낸다.
    const paint = key === "paint";
    const surface = key === "guide" ? "glass" : paint ? "steel" : key;
    if (!Object.hasOwn(materials, surface)) return;
    let finish = finishes.get(source);
    if (!finish) {
      finish = materials[surface as keyof NavalMaterials].clone();
      finish.vertexColors = paint;
      if (paint) finish.map = null;
      if (surface === "glass") {
        finish.emissive.set(key === "guide" ? 0x96ebff : 0xffb75f);
        finish.onBeforeRender = function () { this.emissiveIntensity = (key === "guide" ? 0.27 : 0.075) + night.value * 2.15; };
      }
      finishes.set(source, finish);
      source.dispose();
    }
    part.material = finish;
    part.castShadow = surface !== "glass" && part.parent?.name !== "Distant";
    part.receiveShadow = true;
  });
}

// 권상부는 항만 작전이 두 부모의 수직 이동과 배율만 갱신한다.
// 양자화한 메시의 고유 배율을 보존하고 케이블은 윈치 쪽 끝을 축으로 삼는다.
function rigHoist(scene: Group): void {
  for (const [meshName, jointName, pivot] of [["HookSet", "N4Hook", 0], ["CableSet", "N4Lines", 15.59]] as const) {
    const part = scene.getObjectByName(meshName);
    if (!part?.parent) continue;
    const joint = new Group();
    joint.name = jointName;
    joint.position.y = pivot;
    part.parent.add(joint);
    part.position.y -= pivot;
    joint.add(part);
  }
}

// 정면 계단의 철제 난간을 별채를 감싼 단까지 잇는다. 좌표는 요새 원점 기준이다.
function createTerraceRail(materials: NavalMaterials): Mesh {
  const parts: BoxGeometry[] = [];
  function box(x: number, y: number, z: number, w: number, h: number, d: number) {
    parts.push(new BoxGeometry(w, h, d).translate(x - tower.x, y, z - tower.z));
  }
  for (const [x0, z0, x1, z1] of terraceRails) {
    const w = x1 - x0, d = z1 - z0;
    for (const y of [0.52, 0.93]) box((x0 + x1) / 2, y, (z0 + z1) / 2, w + 0.08, 0.08, d + 0.08);
    const count = Math.ceil((w + d) / 1.3);
    for (let i = 0; i <= count; i++) box(x0 + w * i / count, 0.49, z0 + d * i / count, 0.12, 0.98, 0.12);
  }
  const rail = new Mesh(mergeGeometries(parts), materials.steel.clone());
  for (const part of parts) part.dispose();
  rail.name = "signal-terrace-rail";
  rail.castShadow = rail.receiveShadow = true;
  return rail;
}

export const mountPort: (ctx: SceneContext, parent: Group) => () => void = (ctx, parent) => {
  const shared = acquireNavalMaterials();
  let disposed = false;
  // 콘솔에서 내장 이미지를 blob URL로 읽지 않도록 별도 시트를 쓴다.
  const loader = new TextureLoader();
  const decal = (url: URL) => {
    const texture = loader.load(url.href);
    texture.flipY = false;
    texture.colorSpace = SRGBColorSpace;
    return texture;
  };
  const decals = {
    marks: decal(new URL("./marks.webp", import.meta.url)),
    tide: decal(new URL("./stain.webp", import.meta.url)),
    wet: decal(new URL("./pools.webp", import.meta.url)),
  };
  const southern = { ...decals, marks: decal(new URL("./southern.webp", import.meta.url)) };
  const contact = loader.load(new URL("./contact.webp", import.meta.url).href);
  contact.colorSpace = SRGBColorSpace;
  const { meadowNightUniform: night, windTimeUniform: time } = ctx.core;
  const detail = new Group();
  detail.name = "port-detail";
  parent.add(detail);
  const pending: Promise<void>[] = [];
  function mount(url: URL, name: string, x: number, y: number, z: number, distance: number) {
    const task = loadNavalModel(url).then(({ scene }) => {
      if (disposed) {
        disposeObjectTree(scene);
        return;
      }
      const cargo = name === "supply" || name === "depot-apron" || name === "repair-apron" || name === "transfer-station";
      applySurfaces(scene, shared.materials, night, cargo ? southern : decals);
      if (name === "shipyard-crane") {
        rigHoist(scene);
        const shade = new Mesh(new PlaneGeometry(24, 36), new MeshBasicMaterial({
          map: contact, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
        }));
        shade.rotation.x = -Math.PI / 2;
        shade.position.y = 0.006;
        scene.add(shade);
      }
      if (name === "signal-fort") scene.add(createTerraceRail(shared.materials));
      const lod = new LOD();
      lod.name = name;
      lod.position.set(x, y, z);
      lod.addLevel(scene, 0);
      lod.addLevel(scene.getObjectByName("Distant") ?? new Group(), distance, 0.12);
      detail.add(lod);
      if (name === "outer-mole") {
        const south = lod.clone();
        south.scale.z = -1;
        south.position.z = layout.breakwaters[1].z;
        detail.add(south);
      }
      if (name === "submarine-pier") {
        const outer = lod.clone();
        outer.position.set(pen.x + 19, y, (layout.submarines[2].z + layout.submarines[3].z) / 2);
        detail.add(outer);
      }
    }).catch((error: unknown) => {
      if (!disposed) console.warn("[the-world]", name, error);
    });
    pending.push(task);
  }
  mount(new URL("./quay.glb.gz", import.meta.url), "shipyard-crane", yard.x, layout.quays.shipyard.y + finishOffset, yard.z, 105);
  mount(new URL("./signal.glb.gz", import.meta.url), "signal-fort", tower.x, tower.y, tower.z, 165);
  mount(new URL("./slipway.glb.gz", import.meta.url), "salvage", ramp.x, ramp.lowY + finishOffset, ramp.z, 125);

  mount(new URL("./works.glb.gz", import.meta.url), "shipyard", works.x, layout.quays.shipyard.y + finishOffset, works.z, 132);
  mount(new URL("./dock.glb.gz", import.meta.url), "dry-dock", dock.x, layout.quays.recovery.y, dock.z, 120);
  mount(new URL("./supply.glb.gz", import.meta.url), "supply", depot.x, layout.quays.service.y + finishOffset, depot.z, 156);
  mount(new URL("./submarine.glb.gz", import.meta.url), "submarine-pier", pen.x, layout.quays.service.y + finishOffset, pen.z, 137);
  mount(new URL("./watch.glb.gz", import.meta.url), "radar-watch", watch.x, layout.quays.shipyard.y, watch.z, 143);
  mount(new URL("./north-apron.glb.gz", import.meta.url), "yard-apron", yard.x, layout.quays.shipyard.y + finishOffset, yard.z, 202);
  mount(new URL("./south-apron.glb.gz", import.meta.url), "depot-apron", depot.x, layout.quays.service.y + finishOffset, depot.z, 173);
  mount(new URL("./service-apron.glb.gz", import.meta.url), "repair-apron", ramp.x, layout.quays.service.y + finishOffset, ramp.z, 152);
  const north = layout.breakwaters[0];
  const outerX = pen.x - 22;
  mount(new URL("./north-cables.glb.gz", import.meta.url), "cable-shop", outerX, layout.quays.shipyard.y, north.z - 10, 150);
  mount(new URL("./south-pump.glb.gz", import.meta.url), "transfer-station", outerX, layout.quays.service.y, layout.breakwaters[1].z + 10, 150);
  mount(new URL("./mole.glb.gz", import.meta.url), "outer-mole", north.x, 6, north.z, 195);

  void Promise.all(pending).then(() => {
    if (!disposed) batchHorizon(detail, night);
  }).catch((error: unknown) => console.warn("[the-world] Port horizon", error));

  const beam = createLighthouseBeam();
  beam.root.position.set(tower.x, tower.y + 33, tower.z);
  // 회전과 야간 감쇠는 기존 항구의 시간을 그대로 따른다.
  beam.root.visible = true;
  const cone = beam.root.children[0]!;
  cone.frustumCulled = false;
  cone.onBeforeRender = () => {
    beam.update(ctx.core.options?.isReducedMotion?.() ? 0 : time.value, night.value, ctx.core.rainStrength);
    beam.root.visible = true;
    beam.root.updateMatrixWorld();
  };
  parent.add(beam.root);
  return () => {
    disposed = true;
    for (const map of Object.values(decals)) map.dispose();
    southern.marks.dispose();
    contact.dispose();
    shared.release();
  };
};
