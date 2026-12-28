import { Color, Group, InstancedMesh, LatheGeometry, Object3D, Vector2 } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { mountSpringsModels, type SpringsModel, type SpringsPlacement } from "./springs-finish.js";
import { random, type Mushroom } from "./springs-layout.js";

// Radius in cap widths, height in stem-to-tip units. The Blender families share this silhouette and lean.
const PROFILE = [
  [0.25, -0.10], [0.30, 0.04], [0.255, 0.16], [0.15, 0.43],
  [0.28, 0.395], [0.17, 0.49], [0.18, 0.64],
  [0.66, 0.575], [0.92, 0.565], [1, 0.62],
  [0.94, 0.72], [0.75, 0.85], [0.50, 0.95], [0.26, 0.99], [0, 1],
] as const;

function pose({ x, z, h, width }: Mushroom, ctx: RegionStageContext): Object3D {
  const o = new Object3D();
  o.position.set(x, ctx.groundHeight(x, z), z);
  o.rotation.y = x * 2 + z;
  o.scale.set(width * h, h, width * h);
  o.updateMatrix();
  return o;
}

// The cap colour chooses the family, so a grove reads as a few species rather than one repeated model.
function family({ color, x, z }: Mushroom): "Dome" | "Parasol" | "Bell" {
  if (color === 0xff3038) return "Dome";
  if (color === 0xa14eff) return "Bell";
  if (color === 0x00e0bc) return "Parasol";
  return random(x * 3 + z) < 0.5 ? "Dome" : "Parasol";
}

/** 가까이에서 보는 버섯. `level`이 클수록 가볍다. */
export function mushrooms(ctx: RegionStageContext, plants: readonly Mushroom[], level: 0 | 1 | 2): Group {
  const sites = new Map<SpringsModel, SpringsPlacement[]>();
  for (const plant of plants) {
    const name = `${family(plant)}${level}` as const;
    const list = sites.get(name) ?? [];
    list.push({ matrix: pose(plant, ctx).matrix, color: plant.color });
    sites.set(name, list);
  }
  return mountSpringsModels(ctx, new Group(), sites, true);
}

/** 먼 곳에서 보이는 윤곽. */
export function distantMushrooms(
  ctx: RegionStageContext, plants: readonly Mushroom[], segments: number, part: "cap" | "stem",
): InstancedMesh {
  const profile = part === "stem" ? PROFILE.slice(0, 7) : PROFILE.slice(6);
  const shape = new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), segments);
  const pos = shape.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const a = shape.getAttribute("uv").getX(i) * 2 * Math.PI;
    const y = pos.getY(i);
    const bend = Math.max(0, y);
    pos.setXYZ(i, pos.getX(i) + bend * 0.18, y + (0.013 * Math.sin(3 * a) * Math.hypot(pos.getX(i), pos.getZ(i)) + 0.034 * pos.getX(i)) * bend, pos.getZ(i));
  }
  shape.computeVertexNormals();
  const mesh = new InstancedMesh(shape, ctx.materials.accent, plants.length);
  const tint = new Color();
  plants.forEach((plant, i) => {
    mesh.setMatrixAt(i, pose(plant, ctx).matrix);
    mesh.setColorAt(i, tint.setHex(part === "stem" ? 0xffecc7 : plant.color));
  });
  mesh.receiveShadow = true;
  return mesh;
}
