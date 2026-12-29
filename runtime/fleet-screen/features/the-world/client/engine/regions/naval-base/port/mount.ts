import { DoubleSide, Group, LOD, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace, TextureLoader, type Texture } from "three";
import { useBoxBounds } from "../static-batch.js";
import { loadNavalModel } from "../load-model.js";
import { createLighthouseBeam } from "../../harbor/harbor-lighthouse.js";
import { disposeObjectTree } from "../../../instanced-buckets.js";
import { NAVAL_BASE_LAYOUT as layout } from "../layout.js";
import { acquireNavalMaterials, type NavalMaterials } from "../materials.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { batchHorizon } from "./horizon.js";
import { works, watch } from "./index.js";
import { worldAsset } from "../../../../world-assets.js";

// 마감석 윗면은 보행 판정보다 18mm 높다.
const finishOffset = 0.018;
const { signalTower: tower, slipway: ramp, shipyard: yard, supplyPort: depot, dryDock: dock, submarinePier: pen } = layout;
function applySurfaces(model: Group, materials: NavalMaterials, night: { value: number }, decals: { marks: Texture; tide: Texture; wet: Texture }, lamplight = 0.075) {
  const finishes = new Map<MeshStandardMaterial, MeshStandardMaterial>();
  model.traverse(part => {
    if (!(part instanceof Mesh) || !(part.material instanceof MeshStandardMaterial)) return;
    useBoxBounds(part);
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
        finish.onBeforeRender = function () { this.emissiveIntensity = (key === "guide" ? 0.27 : lamplight) + night.value * 2.15; };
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

export const mountPort: (ctx: SceneContext, parent: Group) => () => void = (ctx, parent) => {
  const shared = acquireNavalMaterials();
  let disposed = false;
  // 콘솔에서 내장 이미지를 blob URL로 읽지 않도록 별도 시트를 쓴다.
  const loader = new TextureLoader();
  const decal = (url: string) => {
    const texture = loader.load(url);
    texture.flipY = false;
    texture.colorSpace = SRGBColorSpace;
    return texture;
  };
  const decals = {
    marks: decal(worldAsset("regions/naval-base/port/marks.webp")),
    tide: decal(worldAsset("regions/naval-base/port/stain.webp")),
    wet: decal(worldAsset("regions/naval-base/port/pools.webp")),
  };
  const southern = { ...decals, marks: decal(worldAsset("regions/naval-base/port/southern.webp")) };
  const contact = loader.load(worldAsset("regions/naval-base/port/contact.webp"));
  contact.colorSpace = SRGBColorSpace;
  const { meadowNightUniform: night, windTimeUniform: time } = ctx.core;
  const detail = new Group();
  detail.name = "port-detail";
  parent.add(detail);
  const pending: Promise<void>[] = [];
  function mount(url: string, name: string, x: number, y: number, z: number, distance: number) {
    const task = loadNavalModel(url).then(({ scene }) => {
      if (disposed) {
        disposeObjectTree(scene);
        return;
      }
      const cargo = name === "supply" || name === "depot-apron" || name === "repair-apron" || name === "transfer-station";
      // 요새의 등과 창은 낮에도 옅은 호박빛을 띤다.
      applySurfaces(scene, shared.materials, night, cargo ? southern : decals, name === "signal-fort" ? 0.24 : undefined);
      if (name === "shipyard-crane") {
        rigHoist(scene);
        const shade = new Mesh(new PlaneGeometry(24, 36), new MeshBasicMaterial({
          map: contact, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
        }));
        shade.rotation.x = -Math.PI / 2;
        shade.position.y = 0.006;
        scene.add(shade);
      }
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
  mount(worldAsset("regions/naval-base/port/quay.glb.gz"), "shipyard-crane", yard.x, layout.quays.shipyard.y + finishOffset, yard.z, 105);
  mount(worldAsset("regions/naval-base/port/signal.glb.gz"), "signal-fort", tower.x, tower.y, tower.z, 165);
  mount(worldAsset("regions/naval-base/port/slipway.glb.gz"), "salvage", ramp.x, ramp.lowY + finishOffset, ramp.z, 125);

  mount(worldAsset("regions/naval-base/port/works.glb.gz"), "shipyard", works.x, layout.quays.shipyard.y + finishOffset, works.z, 132);
  mount(worldAsset("regions/naval-base/port/dock.glb.gz"), "dry-dock", dock.x, layout.quays.recovery.y, dock.z, 120);
  mount(worldAsset("regions/naval-base/port/supply.glb.gz"), "supply", depot.x, layout.quays.service.y + finishOffset, depot.z, 156);
  mount(worldAsset("regions/naval-base/port/submarine.glb.gz"), "submarine-pier", pen.x, layout.quays.service.y + finishOffset, pen.z, 137);
  mount(worldAsset("regions/naval-base/port/watch.glb.gz"), "radar-watch", watch.x, layout.quays.shipyard.y, watch.z, 143);
  mount(worldAsset("regions/naval-base/port/north-apron.glb.gz"), "yard-apron", yard.x, layout.quays.shipyard.y + finishOffset, yard.z, 202);
  mount(worldAsset("regions/naval-base/port/south-apron.glb.gz"), "depot-apron", depot.x, layout.quays.service.y + finishOffset, depot.z, 173);
  mount(worldAsset("regions/naval-base/port/service-apron.glb.gz"), "repair-apron", ramp.x, layout.quays.service.y + finishOffset, ramp.z, 152);
  const north = layout.breakwaters[0];
  const outerX = pen.x - 22;
  mount(worldAsset("regions/naval-base/port/north-cables.glb.gz"), "cable-shop", outerX, layout.quays.shipyard.y, north.z - 10, 150);
  mount(worldAsset("regions/naval-base/port/south-pump.glb.gz"), "transfer-station", outerX, layout.quays.service.y, layout.breakwaters[1].z + 10, 150);
  mount(worldAsset("regions/naval-base/port/mole.glb.gz"), "outer-mole", north.x, 6, north.z, 195);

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
