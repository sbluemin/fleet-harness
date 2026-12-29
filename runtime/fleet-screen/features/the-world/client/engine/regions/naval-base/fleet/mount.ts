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
import { worldAssets } from "../../../../world-assets.js";

const assets = worldAssets("regions/naval-base/fleet/");

function plateMaps() {
  const loader = new TextureLoader();
  function map(name: string) {
    const texture = loader.load(assets[`${name}.webp`]!);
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
    // Vertex alpha tags the surface: 0 weathered hull, 0.25 submarine, 0.5 lit
    // hangar, 1 plain plating. The material stays opaque.
    mat.customProgramCacheKey = () => "naval-plate-weather";
    mat.onBeforeCompile = shader => {
      shader.uniforms["uHullNight"] = ctx.core.meadowNightUniform;
      shader.vertexShader = "varying vec3 hullPosition;\n" + shader.vertexShader.replace(
        "#include <begin_vertex>", "#include <begin_vertex>\nhullPosition = position;",
      );
      shader.fragmentShader = weathering + shader.fragmentShader.replace("#include <color_fragment>", `
          #include <color_fragment>
          float tag = vColor.a;
          float hull = 1. - smoothstep(.05, .2, tag);
          float boat = 1. - smoothstep(.05, .2, abs(tag - .25));
          float bay = 1. - smoothstep(.05, .2, abs(tag - .5));
          if (hull + boat > 0.) diffuseColor.rgb = weather(diffuseColor.rgb, vMapUv, hullPosition, hull);
        `).replace("#include <emissivemap_fragment>", `
          #include <emissivemap_fragment>
          ${ambientPaint}
          // Ceiling strips bounce around the hangar, by day as well as at night.
          totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .78, .48) * bay * (.34 + .34 * uHullNight)
            * mix(1., .62, smoothstep(5., 0., hullPosition.y - 7.5));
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
    mat.aoMap = mat.metalnessMap = mat.roughnessMap = maps.orm;
    mat.normalScale.set(1.5, -1.5);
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
    if (name !== "Plating") {
      mat.customProgramCacheKey = () => "naval-paint-night";
      mat.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${ambientPaint}`);
      };
    }
  }
  mat.onBeforeRender = () => {
    const night = ctx.core.meadowNightUniform.value;
    mat.emissiveIntensity = lamp ? (name === "Windows" ? 0 : 0.32) + night * 1.58 : 0.035 + night * (name === "Plating" ? 0.082 : 0.135);
  };
  return mat;
}

// Hull paint in ship metres. Plates vary in tone, rust washes run down from the
// scuppers and the gallery sill, salt dries above the boot topping, and tyres
// darken the landing strip.
const weathering = `
uniform float uHullNight;
varying vec3 hullPosition;
float plateHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 4375.85); }
float plateNoise(float x) {
  float i = floor(x), f = fract(x);
  return mix(plateHash(vec2(i, 3.)), plateHash(vec2(i + 1., 3.)), f * f * (3. - 2. * f));
}
float wash(vec3 p, float top, float seed) {
  float drop = top - p.y;
  float x = p.x + sign(p.z) * 13. + seed;
  float run = smoothstep(.62, .9, plateNoise(x * 1.9)) * smoothstep(.35, .7, plateNoise(x * .31));
  return run * smoothstep(0., .08, drop) * exp(-max(drop, 0.) * (.5 + 1.3 * plateNoise(x * .83)));
}
vec3 weather(vec3 paint, vec2 plateUv, vec3 p, float hull) {
  float row = floor(plateUv.y * 4.);
  float plate = plateHash(vec2(floor(plateUv.x * 2. + .5 * mod(row, 2.)), row));
  paint *= .86 + .25 * plate;
  if (p.y > 15.3) {
    float lane = 1. - smoothstep(2.4, 6., abs(p.z - 4.));
    float tyres = smoothstep(.5, .95, plateNoise(p.z * 2.7)) * smoothstep(.2, .7, plateNoise(p.x * .09 + floor(p.z * 2.7)));
    return paint * (1. - .5 * lane * tyres);
  }
  float rust = wash(p, 7.1, 0.) + .8 * wash(p, 4.2, 31.) + .55 * wash(p, 13.8, 67.);
  float topside = smoothstep(2.1, 2.3, p.y);
  float edge = 2.1 + 1.5 * plateNoise(p.x * .7) * plateNoise(p.x * 2.3 + 9.);
  float salt = topside * (1. - smoothstep(edge - .3, edge + .5, p.y));
  float slime = (1. - smoothstep(.15, .9, p.y + .35 * plateNoise(p.x * 1.3)));
  paint = mix(paint, vec3(.34, .13, .055), min(.78, rust * hull * mix(.45, 1., topside)));
  paint = mix(paint, vec3(.58, .61, .58), salt * mix(.16, .3, hull));
  paint = mix(paint, vec3(.045, .075, .05), slime * .5);
  return paint * mix(.74, 1., smoothstep(1., 9., p.y) * hull + (1. - hull));
}
`;

// The night fill follows the paint, so black boats stay dark beside pale hulls.
const ambientPaint = "totalEmissiveRadiance *= .3 + 1.6 * dot(diffuseColor.rgb, vec3(.333));";

type Pose = readonly [x: number, z: number, angle: number, y?: number];
// Two aircraft in each through-deck bay, noses out over the gallery on either side.
const stowed: Pose[] = [-57.2, 15.3].flatMap(x => [[x, 11.4, -Math.PI / 2, 7.52], [x, -11.4, Math.PI / 2, 7.52]] as Pose[]);
const parking: Record<string, { jets: Pose[]; lifts: number[] }> = {
  Center: { jets: [[-72, 14, -0.29], [-54, 14, -0.29], [-35, 14, -0.29], [-17, 14, -0.29], [-2, 14, -0.29]], lifts: [-58, 15] },
  North: { jets: [[-80, -11, 0.65], [-64, -11, 0.65], [-48, -11, 0.65], [7, 12, -0.35], [25, 12, -0.35], [58, -11, 0.65]], lifts: [-56, 39] },
  South: { jets: [[-68, -12, 0.44], [-47, -12, 0.44], [25, 12, -0.42]], lifts: [-76, -47, 16] },
};

function deckInstances(source: Mesh, poses: readonly Pose[], height: number) {
  const mesh = new InstancedMesh(source.geometry, source.material, poses.length);
  const matrix = new Matrix4();
  poses.forEach(([x, z, angle, y = height], i) => mesh.setMatrixAt(i, matrix.makeRotationY(angle).setPosition(x, y, z)));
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
      const jets = level === 2 ? arrangement.jets : [...arrangement.jets, ...stowed];
      mount("Jet", jets, layout.carrier.deckHeight);
      if (level === 0) {
        mount("Tips", jets, layout.carrier.deckHeight);
        mount("Gear", jets, layout.carrier.deckHeight);
      }
      mount("Lift", arrangement.lifts.map(dx => [dx, 0, 0]));
    }
    const model = level === 1 && arrangement ? paintedBatches([group], true) : group;
    lod.addLevel(model, distance, 0.09);
  });
  return lod;
}

export async function mountFleet(ctx: SceneContext, parent: Group, disposed: () => boolean) {
  const { scene } = await loadNavalModel(assets["ships.glb.gz"]!);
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
