import {
  DoubleSide, Group, InstancedMesh, LOD, Matrix4, Mesh, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader,
} from "three";
import { disposeObjectTree } from "../../../instanced-buckets.js";
import type { SceneContext } from "../../../scene/scene-context.js";
import { NAVAL_BASE_LAYOUT as layout } from "../layout.js";
import { loadNavalModel } from "../load-model.js";
import { acquireNavalMaterials, type NavalMaterials } from "../materials.js";
import { fleetRange, paintedBatches } from "./range.js";
import { moorings, waterline } from "./waterline.js";

const assets = import.meta.glob<string>("./*.{gz,webp}", { eager: true, query: "?url", import: "default" });

function plateMaps() {
  const loader = new TextureLoader();
  function map(name: string) {
    const texture = loader.load(assets[`./${name}.webp`]!);
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.flipY = false;
    texture.anisotropy = 4;
    return texture;
  }
  const salt = map("salt");
  salt.colorSpace = SRGBColorSpace;
  return { salt, normal: map("normal"), orm: map("orm") };
}

function finish(name: string, shared: NavalMaterials, maps: ReturnType<typeof plateMaps>, ctx: SceneContext) {
  if (name === "copper" || name === "steel" || name === "brass" || name === "glass") {
    return shared[name].clone();
  }
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.67 });
  mat.name = name;
  if (name === "Plating") {
    // Local-space falloff under the flight deck. One shared shader covers all
    // three carriers without adding a row of shadow-casting point lights.
    mat.customProgramCacheKey = () => "naval-plate-lamps";
    mat.onBeforeCompile = shader => {
      shader.uniforms["uHullNight"] = ctx.core.meadowNightUniform;
      shader.vertexShader = "varying vec3 hullPosition;\n" + shader.vertexShader.replace(
        "#include <begin_vertex>", "#include <begin_vertex>\nhullPosition = position;",
      );
      shader.fragmentShader = "uniform float uHullNight; varying vec3 hullPosition;\n" +
        shader.fragmentShader.replace("#include <emissivemap_fragment>", `
          #include <emissivemap_fragment>
          float drop = 13.7 - hullPosition.y;
          float lateral = abs(mod(hullPosition.x + 9., 18.) - 9.);
          float cone = 1. - smoothstep(.35, 1.15 + max(drop, 0.) * .48, lateral);
          float wall = smoothstep(13., 15., abs(hullPosition.z));
          float reach = smoothstep(0., .5, drop) * (1. - smoothstep(.3, 8.5, drop));
          totalEmissiveRadiance += vec3(.48, .30, .15) * uHullNight * cone * wall * reach;
        `);
    };
    mat.map = maps.salt;
    mat.normalMap = maps.normal;
    mat.normalScale.y = -1;
    mat.aoMap = mat.metalnessMap = mat.roughnessMap = maps.orm;
    mat.metalness = 0.1;
    mat.roughness = 1;
  }
  const lamp = name === "Windows" || name === "Guides" || name === "Beacon";
  if (lamp) {
    if (name === "Windows") mat.side = DoubleSide;
    mat.emissive.setHex(name === "Windows" ? 0xffa751 : name === "Guides" ? 0x74dfff : 0xff3722);
    mat.roughness = 0.24;
  } else {
    mat.emissive.setHex(0x82a4ca);
  }
  mat.onBeforeRender = () => {
    const night = ctx.core.meadowNightUniform.value;
    mat.emissiveIntensity = lamp ? (name === "Windows" ? 0 : 0.32) + night * 1.58 : 0.035 + night * (name === "Plating" ? 0.082 : 0.135);
  };
  return mat;
}

type Pose = readonly [x: number, z: number, angle: number];
const parking: Record<string, { jets: Pose[]; lifts: number[] }> = {
  Center: { jets: [[-72, 14, -0.29], [-54, 14, -0.29], [-35, 14, -0.29], [-17, 14, -0.29], [-2, 14, -0.29]], lifts: [-58, 15] },
  North: { jets: [[-80, -11, 0.65], [-64, -11, 0.65], [-48, -11, 0.65], [7, 12, -0.35], [25, 12, -0.35], [58, -11, 0.65]], lifts: [-56, 39] },
  South: { jets: [[-68, -12, 0.44], [-47, -12, 0.44], [25, 12, -0.42]], lifts: [-76, -47, 16] },
};

function deckInstances(source: Mesh, poses: readonly Pose[], height: number) {
  const mesh = new InstancedMesh(source.geometry, source.material, poses.length);
  const matrix = new Matrix4();
  poses.forEach(([x, z, angle], i) => mesh.setMatrixAt(i, matrix.makeRotationY(angle).setPosition(x, height, z)));
  mesh.computeBoundingSphere();
  return mesh;
}

// Keep one unrendered assembly in the epoch so the regular tree disposal
// releases the extended tips along with the shared airframe and wheels.
function flightTemplate(parts: Map<string, Mesh[]>) {
  const template = new Group();
  template.name = "deck-jet-template";
  template.visible = false;
  const gear = new Group();
  gear.name = "LandingGear";
  gear.visible = false;
  for (const part of ["Jet0", "Flight0", "Gear0"]) {
    for (const piece of parts.get(part) ?? []) {
      piece.castShadow = true;
      piece.receiveShadow = true;
      (part === "Gear0" ? gear : template).add(piece);
    }
  }
  template.add(gear);
  return template;
}

/**
 * Pass the mounted naval-fleet group. Wheel contact is at y=0, nose along +X.
 * The jet starts with wings extended. Show LandingGear only during the roll.
 * Operations moves and removes the group. Fleet owns its geometry and materials.
 */
export function makeDeckJet(fleet: Group): Group {
  const template = fleet.getObjectByName("deck-jet-template");
  if (!(template instanceof Group)) throw new Error("Deck jet requires a mounted fleet");
  const jet = template.clone();
  jet.name = "deck-jet";
  jet.visible = true;
  return jet;
}

function ship(parts: Map<string, Mesh[]>, kind: string, x: number, z: number, yaw = 0) {
  const lod = new LOD();
  lod.name = kind;
  lod.position.set(x, layout.carrier.waterY, z);
  lod.rotation.y = yaw;
  const arrangement = parking[kind];
  // The plaza faces the stern, 108 m nearer than the centre of the ship.
  // Keep its gallery in the first level even when approaching from the gate.
  const near = kind === "Center" ? 205 : 149;
  const distances = arrangement ? [0, near, 302] : [0, 108, 226];
  distances.forEach((distance, level) => {
    const group = new Group();
    function mount(part: string, poses?: Pose[], height = 0) {
      for (const source of parts.get(part + level) ?? []) {
        const mesh = poses ? deckInstances(source, poses, height) : source.clone();
        mesh.name = source.name;
        mesh.receiveShadow = level !== 2;
        mesh.castShadow = level === 0;
        group.add(mesh);
      }
    }
    mount(kind);
    if (arrangement) {
      mount("Hull");
      mount("Jet", arrangement.jets, layout.carrier.deckHeight);
      if (level === 0) {
        mount("Tips", arrangement.jets, layout.carrier.deckHeight);
        mount("Gear", arrangement.jets, layout.carrier.deckHeight);
      }
      mount("Lift", arrangement.lifts.map(dx => [dx, 0, 0]));
    }
    const model = level === 1 && arrangement ? paintedBatches([group], true) : group;
    lod.addLevel(model, distance, 0.09);
  });
  return lod;
}

export async function mountFleet(ctx: SceneContext, parent: Group, disposed: () => boolean) {
  const { scene } = await loadNavalModel(assets["./ships.glb.gz"]!);
  if (disposed()) {
    disposeObjectTree(scene);
    return;
  }
  const shared = acquireNavalMaterials();
  const maps = plateMaps();
  const materials = new Map<string, MeshStandardMaterial>();
  const parts = new Map<string, Mesh[]>();
  // Blender exports one batch per part, level and finish, e.g. Hull0_Plating.
  scene.traverse((mesh) => {
    if (!(mesh instanceof Mesh)) return;
    const [part, name] = mesh.name.split("_");
    if (!part || !name) return;
    let material = materials.get(name);
    if (!material) {
      material = finish(name, shared.materials, maps, ctx);
      materials.set(name, material);
    }
    mesh.material.dispose();
    mesh.material = material;
    const batch = parts.get(part) ?? [];
    batch.push(mesh);
    parts.set(part, batch);
  });
  const fleet = new Group();
  fleet.name = "naval-fleet";
  const ships: LOD[] = [];
  const variants = { north: "North", center: "Center", south: "South" };
  for (const berth of layout.carriers) {
    ships.push(ship(parts, variants[berth.id], berth.x, berth.z, berth.rotationY));
  }
  for (const berth of layout.destroyers) ships.push(ship(parts, "Escort", berth.x, berth.z));
  for (const berth of layout.submarines) ships.push(ship(parts, "Sub", berth.x, berth.z));
  fleet.add(fleetRange(ships), moorings(), waterline(ctx), flightTemplate(parts));
  parent.add(fleet);
  fleet.updateMatrixWorld(true);
  ctx.core.options?.onAssetMounted?.(fleet);
  // Scene rebuild disposes the epoch's geometries and materials before releasing its textures.
  return () => {
    for (const texture of Object.values(maps)) texture.dispose();
    shared.release();
  };
}
