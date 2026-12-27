import { Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Vector3 } from "three";
import { disposeObjectTree } from "../../instanced-buckets.js";
import type { RegionFrame } from "../region-contract.js";
import { NAVAL_BASE_LAYOUT as base, NAVAL_PIER_LIGHTS } from "./layout.js";
import { loadNavalModel } from "./load-model.js";
import type { NavalMaterials } from "./materials.js";

const { deck, lookout, y } = base.pier;
const detailRanges = { Edge: 92, Rail: 76, Light: 175, Beacon: 118, Bollard: 100, Barrier: 155 };
type Part = keyof typeof detailRanges;

function placements() {
  const byPart: Record<Part, Matrix4[]> = { Edge: [], Rail: [], Light: [], Beacon: [], Bollard: [], Barrier: [] };
  function place(part: Part, x: number, z: number, yaw: number, width = 6, height: number = y) {
    const transform = new Matrix4().makeRotationY(yaw);
    if (width !== 6) transform.scale(new Vector3(width / 6, 1, 1));
    transform.setPosition(x - base.center.x, height + 0.032, z - base.center.z);
    byPart[part].push(transform);
  }

  // 가운데 4m는 항상 비운다. 전망대의 남쪽 가장자리만 바깥으로 옮긴다.
  for (const side of [-1, 1]) {
    const yaw = side < 0 ? Math.PI : 0;
    for (let start: number = deck.x0; start < deck.x1; start += 6) {
      const x = start + 3;
      const recess = side > 0 && x >= lookout.x0 && x < lookout.x1;
      const z = recess ? lookout.z1 : side < 0 ? deck.z0 : deck.z1;
      const left = side > 0 && start >= lookout.x0 && !recess ? Math.max(start, lookout.x1) : start;
      const right = recess && start + 12 > lookout.x1 ? lookout.x1 : start + 6;
      const mid = (left + right) / 2;
      place("Edge", mid, z, yaw, right - left);
      const lamp = NAVAL_PIER_LIGHTS.some(p => p.x === x && p.side === side);
      if (lamp) place("Light", x, z, yaw);
      else if ((start - deck.x0) % 24 === (side > 0 ? 0 : 12)) place("Bollard", mid, z, yaw);
      else place("Rail", mid, z, yaw, right - left);
      if (right < deck.x1 && (start - deck.x0) % 12 === 0) place("Beacon", right, z, yaw);
    }
  }
  const outer = Math.PI / 2;
  place("Edge", deck.x1, base.pier.z, outer);
  place("Rail", deck.x1, base.pier.z, outer);
  for (const z of [deck.z0 + 0.5, deck.z1 - 0.5]) place("Light", deck.x1, z, outer);
  for (const x of [lookout.x0, lookout.x1]) {
    const yaw = x === lookout.x0 ? -outer : outer;
    const length = lookout.z1 - deck.z1;
    for (const part of ["Edge", "Rail"] as const) place(part, x, deck.z1 + length / 2, yaw, length);
  }

  // 중앙 안벽과 외항 보행 끝. 회수 경사로와 크레인의 작업 구역은 건드리지 않는다.
  for (const [from, to] of [[base.quays.central.z0, deck.z0], [deck.z1, base.quays.central.z1]] as const) {
    for (let z = from + 3; z <= to - 3; z += 6) {
      place("Edge", deck.x0, z, outer);
      place(z % 4 === 0 ? "Bollard" : "Rail", deck.x0, z, outer);
    }
  }
  for (const sign of [-1, 1]) {
    const yaw = sign === 1 ? 0 : Math.PI;
    for (let x = 398; x < 456; x += 6) {
      place("Barrier", x, sign * base.coast.walkingLimit, yaw, 6, 3.2);
    }
  }
  return byPart;
}

/** 묶음 하나 안에서도 카메라 가까이의 구간만 그린다. 반경을 8m 나눠 경계에서 깜빡이지 않는다. */
function detailBatch(source: Mesh, material: MeshStandardMaterial, transforms: Matrix4[], radius: number) {
  const mesh = new InstancedMesh(source.geometry, material, transforms.length);
  mesh.name = source.name;
  mesh.receiveShadow = true;
  transforms.forEach((transform, i) => mesh.setMatrixAt(i, transform));
  mesh.computeBoundingSphere();
  const active = new Uint8Array(transforms.length);
  mesh.visible = false;
  return {
    mesh,
    update(frame: RegionFrame) {
      let changed = false;
      for (let i = 0; i < transforms.length; i++) {
        const e = transforms[i]!.elements;
        const distanceSq = (e[12] - frame.cameraX) ** 2 + (e[13] - (frame.cameraY ?? 0)) ** 2 + (e[14] - frame.cameraZ) ** 2;
        const show = distanceSq < (radius + (active[i] ? 8 : 0)) ** 2 ? 1 : 0;
        if (show !== active[i]) {
          active[i] = show;
          changed = true;
        }
      }
      if (changed) {
        mesh.count = 0;
        for (let i = 0; i < transforms.length; i++) {
          if (active[i]) mesh.setMatrixAt(mesh.count++, transforms[i]!);
        }
        mesh.instanceMatrix.needsUpdate = true;
        mesh.visible = mesh.count > 0;
      }
      if (material.name === "glass") material.emissiveIntensity = 0.25 + frame.night * 2.8;
    },
  };
}

export function createQuayDetails(materials: NavalMaterials) {
  const root = new Group();
  root.name = "naval-quay-details";
  const batches: ReturnType<typeof detailBatch>[] = [];
  let disposed = false;
  let requested = false;
  async function mount() {
    const { scene } = await loadNavalModel(new URL("./quay-edge.glb.gz", import.meta.url));
    if (disposed) {
      disposeObjectTree(scene);
      return;
    }
    const locations = placements();
    scene.traverse(part => {
      if (!(part instanceof Mesh) || !(part.material instanceof MeshStandardMaterial)) return;
      const name = part.name.split("_")[0] as Part;
      const key = part.material.name as keyof NavalMaterials;
      const finish = materials[key].clone();
      if (key === "glass") {
        const light = name === "Light" ? 0xffbb62 : name === "Barrier" ? 0xff5926 : 0x78deff;
        finish.emissive.setHex(light);
      }
      const batch = detailBatch(part, finish, locations[name], detailRanges[name]);
      batches.push(batch);
      root.add(batch.mesh);
      part.material.dispose();
    });
  }
  return {
    root,
    dispose() { disposed = true; },
    update(frame: RegionFrame) {
      if (!requested && frame.edgeDistance < 200) {
        requested = true;
        void mount().catch(error => console.warn("[the-world] Failed to load quay details", error));
      }
      for (const batch of batches) batch.update(frame);
    },
  };
}
